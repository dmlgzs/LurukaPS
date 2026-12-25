import policy from '../configs/fruit-tree-star-policy.json' with { type: 'json' }
import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ensure, GameError } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const warned = new Set()
const definitions = new WeakMap()
ensure(
    policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.userApproved === true &&
        policy.officiallyVerified === false &&
        policy.scope === 'per-planted-root' &&
        policy.experience === 'successful-harvest-closed-uniform-table-upgrade-min-max-threshold' &&
        policy.upgrade === 'one-level-zero-overflow-target-seed-condition' &&
        policy.cycle === 'preserve-current-cycle-seed-and-sealed-rewards-use-new-seed-next-cycle' &&
        policy.workers === 'count-when-stored-not-when-warehouse-claimed' &&
        policy.pending === 'recheck-on-home-level-change-and-login-without-another-draw' &&
        policy.dnaPity === 'owner-and-seed-no-cross-star-transfer' &&
        policy.legacy === 'adopt-zero-only-preserve-unproven-nonzero-and-suspend' &&
        policy.removal === 'discard-local-root-experience-table-seed-refund-only',
    'Invalid LOCAL fruit tree star policy',
    ErrorCode.GameConfig,
)
export const fruitTreeStarsEnabled = policy.enabled
function diagnose(reason, seed) {
    const key = reason + ':' + seed
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    console.warn(
        '[fruit-tree-stars] ' + JSON.stringify({ reason, seed, action: 'preserve-harvest-pause-star-progression' }),
    )
}
function homeView(state) {
    return readDraftBranch(state, 'home')
}
function ledger(state) {
    const home = homeView(state),
        saved = readDraftField(home, 'fruitTreeStars')
    if (saved === undefined) return undefined
    if (
        !object(saved) ||
        saved.version !== 1 ||
        saved.origin !== 'LOCAL' ||
        saved.owner_id !== state.player?.basic_info?.id ||
        !uint(saved.revision) ||
        !uint(saved.home_level) ||
        !object(saved.roots) ||
        !Array.isArray(saved.pending) ||
        !saved.pending.every(positive) ||
        new Set(saved.pending).size !== saved.pending.length
    ) {
        diagnose('unverifiable-local-ledger')
        return null
    }
    return saved
}
function rootRecord(state, build) {
    const saved = ledger(state)
    if (saved === null) return null
    const row = saved?.roots[build.guid]
    if (row === undefined) return undefined
    if (
        !object(row) ||
        row.version !== 1 ||
        row.seed_id !== build.crop_info.seed_id ||
        (row.suspended !== undefined && row.suspended !== 'legacy-experience') ||
        (row.suspended !== 'legacy-experience' &&
            (!uint(row.exp) || !uint(row.last_cycle) || typeof row.pending !== 'boolean'))
    ) {
        diagnose('unverifiable-local-root', build.crop_info.seed_id)
        return null
    }
    return row
}
function put(state, guid, row) {
    const old = ledger(state)
    if (old === null) return false
    const roots = { ...old?.roots }
    if (row === undefined) delete roots[guid]
    else roots[guid] = row
    ensure(uint((old?.revision ?? 0) + 1), 'Fruit tree star revision overflow', ErrorCode.GameConfig)
    state.home.fruitTreeStars = {
        version: 1,
        origin: 'LOCAL',
        owner_id: state.player.basic_info.id,
        revision: (old?.revision ?? 0) + 1,
        home_level: old?.home_level ?? state.home.level,
        roots,
        pending: Object.entries(roots)
            .filter(([, r]) => r?.pending === true)
            .map(([key]) => Number(key)),
    }
    return true
}
export function initializeFruitTreeStars(tables, state, build, fresh = false) {
    const seed = tables.find('home_seeds', build.crop_info?.seed_id)
    if (![2, 3].includes(seed?.harvestType)) return null
    if (!positive(state.player?.basic_info?.id) || !positive(build.guid) || !positive(state.home?.level)) {
        diagnose('invalid-root-owner-or-identity', seed.id)
        return null
    }
    const saved = ledger(state)
    if (saved === null) return null
    if (!fresh) {
        const row = rootRecord(state, build)
        if (row !== undefined) {
            if (row && !row.suspended) build.crop_info.fruit_tree_exp = row.exp
            return row
        }
    }
    const row =
        !fresh && build.crop_info.fruit_tree_exp !== undefined && build.crop_info.fruit_tree_exp !== 0
            ? { version: 1, seed_id: seed.id, suspended: 'legacy-experience' }
            : { version: 1, seed_id: seed.id, exp: 0, last_cycle: 0, pending: false }
    if (!put(state, build.guid, row)) return null
    if (row.suspended) diagnose('unproven-nonzero-experience', seed.id)
    else build.crop_info.fruit_tree_exp = 0
    return row
}
function definition(tables, seedId) {
    let cache = definitions.get(tables)
    if (!cache) definitions.set(tables, (cache = new Map()))
    if (cache.has(seedId)) return cache.get(seedId)
    const seed = tables.find('home_seeds', seedId)
    let result = null
    if ([2, 3].includes(seed?.harvestType)) {
        if (seed.nextLevelSeedId === 0) result = { seed, maximum: true }
        else {
            const numbers = String(seed.upgrade).split('|').map(Number),
                target = tables.find('home_seeds', seed.nextLevelSeedId)
            if (
                numbers.length === 3 &&
                numbers.every(uint) &&
                numbers[0] <= numbers[1] &&
                numbers[2] > 0 &&
                target &&
                target.id !== seed.id &&
                target.harvestType === seed.harvestType &&
                target.cropID === seed.cropID &&
                target.fieldType === seed.fieldType &&
                target.homeItemSize === seed.homeItemSize
            )
                result = { seed, target, min: numbers[0], max: numbers[1], threshold: numbers[2] }
        }
    }
    if (!result) diagnose('unsupported-upgrade-definition', seedId)
    cache.set(seedId, result)
    return result
}
function eligible(tables, state, definition, adapter) {
    const text = definition.target.upgradeCondition
    if (text) {
        const parts = text.split('#').map(Number)
        if (
            parts.length !== 2 ||
            parts[0] !== 15017 ||
            !positive(parts[1]) ||
            tables.find('common_condition', 15017)?.name !== 'HomeLevelup'
        ) {
            diagnose('unsupported-target-condition', definition.target.id)
            return false
        }
        if (state.home.level < parts[1]) return false
    }
    try {
        adapter.validate(tables, definition.target)
    } catch (error) {
        if (!(error instanceof GameError) || ![ErrorCode.GameConfig, ErrorCode.FunctionClosed].includes(error.code))
            throw error
        diagnose('unsupported-target-lifecycle:' + error.message, definition.target.id)
        return false
    }
    return true
}
function upgrade(tables, state, build, row, d, adapter) {
    if (!row.pending || d.maximum || !eligible(tables, state, d, adapter)) return row
    // Validation is read-only. Applying an admitted transition may not hide
    // lifecycle corruption or an unexpected exception behind optional progress.
    adapter.apply(tables, state, build, d.target)
    return { ...row, seed_id: d.target.id, exp: 0, pending: false }
}
export function recordFruitTreeHarvest(tables, state, build, cycle, rng, adapter, cycleSeedId) {
    const row = initializeFruitTreeStars(tables, state, build)
    if (!row || row.suspended) return false
    const d = definition(tables, build.crop_info.seed_id)
    if (!d || d.maximum) return false
    const source = cycleSeedId ? definition(tables, cycleSeedId) : d
    if (!source || source.maximum) return false
    ensure(positive(cycle), 'Invalid fruit tree harvest cycle', ErrorCode.GameConfig)
    if (cycle <= row.last_cycle) return false
    let exp = row.exp
    if (exp < d.threshold) {
        const span = source.max - source.min + 1,
            value = source.min === source.max ? 0 : rng(span)
        ensure(uint(value) && value < span, 'Invalid fruit star experience random result', ErrorCode.InvalidLogic)
        exp = Math.min(d.threshold, exp + source.min + value)
    }
    const next = upgrade(
        tables,
        state,
        build,
        { ...row, exp, last_cycle: cycle, pending: exp >= d.threshold },
        d,
        adapter,
    )
    put(state, build.guid, next)
    build.crop_info.fruit_tree_exp = next.exp
    return true
}
export function clearFruitTreeStars(state, guid) {
    const saved = ledger(state)
    if (saved && Object.hasOwn(saved.roots, guid)) put(state, guid, undefined)
}
export function fruitTreeStarsRevision(state) {
    return readDraftField(homeView(state), 'fruitTreeStars')?.revision ?? 0
}
export function fruitTreeStarsDue(state) {
    const home = homeView(state),
        saved = readDraftField(home, 'fruitTreeStars')
    return !!saved?.pending?.length && saved.home_level !== home.level
}
export function refreshFruitTreeStars(tables, state, adapterFor, force = false) {
    if (!force && !fruitTreeStarsDue(state)) return null
    const saved = ledger(state)
    if (!saved?.pending.length) return null
    const home = state.home,
        builds = readDraftField(home, 'builds'),
        positions = new Map(builds.map((b, i) => [b.guid, i]))
    let nextBuilds
    const changed = []
    for (const guid of saved.pending) {
        const index = positions.get(guid),
            before = builds[index]
        if (!before?.crop_info?.seed_id) {
            diagnose('pending-root-unavailable')
            continue
        }
        const row = rootRecord(state, before),
            d = definition(tables, before.crop_info.seed_id)
        if (!row || row.suspended || !row.pending || !d || d.maximum) continue
        const build = { ...before, crop_info: { ...before.crop_info } },
            adapter = adapterFor(d.seed.harvestType)
        const next = upgrade(tables, state, build, row, d, adapter)
        if (next === row) continue
        put(state, guid, next)
        build.crop_info.fruit_tree_exp = next.exp
        ;(nextBuilds ??= builds.slice())[index] = build
        changed.push(build)
    }
    if (nextBuilds) home.builds = nextBuilds
    // Only a real level edge or explicit login reaches this scan. Remember a
    // failed condition without scheduling another timer or drawing more EXP.
    const current = ledger(state)
    if (current.home_level !== home.level) state.home.fruitTreeStars = { ...current, home_level: home.level }
    if (changed.length) state.homeRevision = (state.homeRevision ?? 0) + 1
    return changed.length ? changed : null
}
