import { copyData } from './plain-data.js'
import { forkCombatJournal, carryDamageJournal, carryHistory } from './damage-journal.js'
import { trackedRows, registerBagView, registerDraftView, readDraftField, readDraftBranch } from './dirty-rows.js'
import { manageWorld, worldView, aliasWorldDraft } from './world-object-draft.js'
import { managePets, petView, petProjection, aliasPetDraft } from './roster-draft.js'
import { isEnergySnapshot } from './roster-index.js'

export { readDraftField } from './dirty-rows.js'
const privateDrafts = new WeakSet()
// Fields a projection took from its base, untouched by the request. The base
// is only ever read, so such a value is still what an earlier save stored.
const lent = new WeakMap()
export const lentFields = (projection) => lent.get(projection)?.keys
// Replacing the cooldown record keeps its per-hero table when only a clock moved.
export const lentCooldowns = (projection) => lent.get(projection)?.cooldowns
export const isQueryDraft = (state) => privateDrafts.has(state)
export function aliasQueryDraft(source, target) {
    registerDraftView(
        target,
        (key) => readDraftField(source, key),
        (key) => readDraftBranch(source, key),
    )
    aliasWorldDraft(source, target)
    aliasPetDraft(source, target)
    if (privateDrafts.has(source)) privateDrafts.add(target)
}
const nested = new Map([
    ['', new Set(['player', 'world', 'home', 'combat', 'gacha', 'journey', 'achievements', 'worldObjectAoi'])],
    ['player', new Set(['sbag_infos', 'heros_info'])],
])

// Synchronous opt-in queries still execute observers and the codec. Defer
// detaching an object until the callback first touches that domain. Only
// compare observed/replaced roots, preserving JSON omission and key order.
export function queryDraft(base, managedRows = false, local = false, scope = '') {
    const state = {},
        unread = new Map(),
        branches = new Map()
    privateDrafts.add(state)
    for (const key of Object.keys(base)) {
        const { value, get: read } = Object.getOwnPropertyDescriptor(base, key)
        if (managedRows && (key === 'worldObjects' || key === 'pets') && trackedRows(value)) {
            own(key, value)
            if (key === 'worldObjects') manageWorld(state, copyData)
            else managePets(state, copyData)
            continue
        }
        if (!read && (value === null || typeof value !== 'object')) {
            own(key, value)
            continue
        }
        const get = () => {
            const source = read ? base[key] : value
            if (
                local &&
                nested.get(scope)?.has(key) &&
                source &&
                [Object.prototype, null].includes(Object.getPrototypeOf(source))
            ) {
                // A request can update one lease without opening inventory, work queues or hit history.
                const child = queryDraft(source, false, true, scope ? scope + '.' + key : key)
                if (key === 'player' && child.borrowed('sbag_infos')) registerBagView(child.state, source.sbag_infos)
                branches.set(key, child)
                return own(key, child.state)
            }
            // Sealed when built and only ever replaced as a whole.
            return own(key, isEnergySnapshot(source) ? source : copyData(source))
        }
        unread.set(key, get)
        Object.defineProperty(state, key, { get, set: (next) => own(key, next), configurable: true, enumerable: true })
    }
    function own(key, value) {
        unread.delete(key)
        Object.defineProperty(state, key, { value, writable: true, configurable: true, enumerable: true })
        return value
    }
    function borrowed(key) {
        return unread.has(key) && Object.getOwnPropertyDescriptor(state, key)?.get === unread.get(key)
    }
    // Do not invoke the writable accessors just to compare or publish a read.
    function view(key) {
        if (key === 'worldObjects') return worldView(state)
        if (key === 'pets') return petView(state)
        return state[key]
    }
    function unchanged(except, excludeRoots = false) {
        let keys = Object.keys(base).filter((key) => unread.has(key) || base[key] !== undefined)
        let current = Object.keys(state)
        if (excludeRoots && except) {
            keys = keys.filter((key) => !except.has(key))
            current = current.filter((key) => !except.has(key))
        }
        let i = 0
        for (const key of current) {
            const untouched = borrowed(key)
            const value = untouched ? undefined : view(key)
            if (!untouched && value === undefined) continue
            if (keys[i++] !== key) return false
            if (except?.has(key)) continue
            const child = branches.get(key)
            if (child && child.state === value) {
                if (!child.unchanged()) return false
                continue
            }
            if (!untouched && value !== base[key] && JSON.stringify(value) !== JSON.stringify(base[key])) return false
        }
        return i === keys.length
    }
    // Only the private projection may borrow. A reference retained by the
    // caller keeps its own accessors, never a mutable view into the store.
    function projection(runtime = false, writes) {
        // Persistence projections are dictionaries. A deferred runtime image
        // must retain header prototypes used by the existing combat readers.
        const combat = runtime && scope === 'combat',
            selected = (path) =>
                !writes ||
                writes.some((field) => field === path || field.startsWith(path + '.') || path.startsWith(field + '.')),
            result = combat
                ? forkCombatJournal(base, true)
                : Object.create(runtime ? Object.getPrototypeOf(base) : null),
            untouched = new Set()
        // Never hold the base itself: each generation would keep the one before it.
        lent.set(result, {
            keys: untouched,
            cooldowns: scope === 'combat' ? base.heroCooldowns?.actors : undefined,
        })
        // Keep the native block journals on runtime-only scene publications.
        // Enumerating their compatibility getters destroys the COW baseline.
        if (combat)
            for (const key of Object.keys(result))
                if (!Object.hasOwn(state, key) && selected(scope + '.' + key)) delete result[key]
        for (const key of Object.keys(state)) {
            const path = scope ? scope + '.' + key : key
            const own = !borrowed(key)
            if (Object.hasOwn(base, key) && (!own || !selected(path))) untouched.add(key)
            if (!selected(path)) {
                if (!combat && Object.hasOwn(base, key))
                    Object.defineProperty(result, key, {
                        value: base[key],
                        writable: true,
                        configurable: true,
                        enumerable: true,
                    })
                continue
            }
            if (combat && !own) continue
            // An untouched hit journal keeps its blocks. Reading it here would
            // expand and then copy the whole history for every request.
            if (scope === 'combat' && key === 'breakDamageElements' && !own) {
                carryDamageJournal(base, result)
                continue
            }
            if (scope === 'combat' && !own && carryHistory(base, result, key)) continue
            const child = branches.get(key)
            const value = !own ? base[key] : key === 'pets' && managedRows ? petProjection(state) : view(key)
            const next = child && child.state === value ? child.projection(runtime, writes) : value
            if (runtime && (combat || key === '__proto__'))
                Object.defineProperty(result, key, {
                    value: next,
                    writable: true,
                    configurable: true,
                    enumerable: true,
                })
            else result[key] = next
        }
        return result
    }
    function unchangedBranch(key, except) {
        const child = branches.get(key)
        return !!child && child.state === state[key] && child.unchanged(except)
    }
    // Classify a persistence-only change in one walk. No result is cached:
    // retained mutable references are compared again on the next invocation.
    function changesWithin(except, nested, inspect = false) {
        const keys = Object.keys(base).filter((key) => unread.has(key) || base[key] !== undefined),
            changed = new Set()
        let i = 0
        for (const key of Object.keys(state)) {
            const untouched = borrowed(key),
                value = untouched ? undefined : view(key)
            if (!untouched && value === undefined) continue
            if (keys[i++] !== key) return
            if (except?.has(key) && !inspect) continue
            const child = branches.get(key)
            if (child && child.state === value && nested?.has(key)) {
                const changes = child.changesWithin(nested.get(key), undefined, true)
                if (!changes) return
                if (changes.size) changed.add(key)
                continue
            }
            const equal =
                untouched ||
                value === base[key] ||
                (child && child.state === value
                    ? child.unchanged()
                    : JSON.stringify(value) === JSON.stringify(base[key]))
            if (equal) continue
            if (!except?.has(key)) return
            changed.add(key)
        }
        if (i === keys.length) return changed
    }
    registerDraftView(
        state,
        (key) => {
            if (borrowed(key)) return base[key]
            const value = view(key),
                child = branches.get(key)
            return child && child.state === value ? child.projection() : value
        },
        (key) => (borrowed(key) ? base[key] : view(key)),
    )
    return { state, unchanged, projection, borrowed, unchangedBranch, changesWithin }
}
