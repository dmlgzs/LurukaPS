import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { starterProfileMode } from './starter-profile.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { TaskGraphs } from './tasks.js'
import { battleMessageCount } from './battle-message-events.js'
import { projectCurrentHeroes } from './hero-compatibility.js'
import { noticeSourceFingerprint } from './source-diagnostics.js'
import { readDraftBranch, readDraftField } from './dirty-rows.js'
const basicInfo = (state) => readDraftField(readDraftBranch(state, 'player'), 'basic_info')
// HomeLevelCond reads the scene stage (SCHomeSync.home_lv), not cultivation level.
const homeStage = (state) => readDraftBranch(state, 'home')?.stage ?? 1

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const valid = (v, message) => ensure(v, message, ErrorCode.GameConfig)
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const models = new WeakMap()

export function parseSystemUnlockCondition(text) {
    valid(typeof text === 'string', 'System unlock expression is malformed')
    if (!text.trim()) return { type: 'true' }
    const tokens = text.match(/\d+(?:#\d+)*|&&|\|\||[()]/g) ?? []
    valid(tokens.join('') === text.replace(/\s/g, ''), 'System unlock expression contains unknown syntax')
    let at = 0
    const atom = () => {
        if (tokens[at] === '(') {
            at++
            const result = or()
            valid(tokens[at++] === ')', 'System unlock expression is unbalanced')
            return result
        }
        const raw = tokens[at++]
        valid(/^\d+(?:#\d+)*$/.test(raw ?? ''), 'System unlock expression is missing a condition')
        const values = raw.split('#').map(Number)
        valid(values.every(uint), 'System unlock condition values are malformed')
        return { type: 'condition', values }
    }
    const and = () => {
        let left = atom()
        while (tokens[at] === '&&') {
            at++
            left = { type: 'and', left, right: atom() }
        }
        return left
    }
    const or = () => {
        let left = and()
        while (tokens[at] === '||') {
            at++
            left = { type: 'or', left, right: and() }
        }
        return left
    }
    const tree = or()
    valid(at === tokens.length, 'System unlock expression contains trailing data')
    return tree
}
function visit(tree, callback) {
    if (tree.type === 'condition') callback(tree.values)
    if (tree.left) visit(tree.left, callback)
    if (tree.right) visit(tree.right, callback)
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    let usesHomeStage = false
    const rows = tables.get('system_unlock'),
        byId = new Map(),
        nodes = new Map(),
        tasks = new Set(),
        entrusts = new Set(),
        messages = new Set(),
        graphs = new TaskGraphs(tables)
    for (const row of rows) {
        valid(positive(row.id) && !byId.has(row.id), 'System unlock directory is malformed')
        byId.set(row.id, { ...row, tree: parseSystemUnlockCondition(row.unlockCondi) })
    }
    for (const row of byId.values())
        visit(row.tree, ([kind, ...p]) => {
            ensure(
                [2004, 2007, 11009, 12045, 12042, 13044, 61009].includes(kind),
                'System unlock condition is not implemented: ' + kind,
                ErrorCode.FunctionClosed,
            )
            valid(
                p.length === ([12045, 13044, 61009].includes(kind) ? 2 : 1) && p.every(positive),
                'System unlock condition parameters are malformed',
            )
            if (kind === 2007 || kind === 12045) {
                valid(tables.find('task', p[0]), 'System unlock task configuration is missing')
                if (kind === 2007) tasks.add(p[0])
                else {
                    valid(graphs.get(p[0]).nodes.has(p[1]), 'System unlock task node is missing')
                    nodes.set(p.join(':'), p)
                }
            }
            if (kind === 11009) usesHomeStage = true
            if (kind === 12042) valid(byId.has(p[0]), 'System unlock dependency is missing')
            if (kind === 13044) {
                valid(tables.find('dungeon_entrust', p[0]), 'System unlock commission configuration is missing')
                entrusts.add(p[0])
            }
            if (kind === 61009) messages.add(p[0])
        })
    const visiting = new Set(),
        done = new Set()
    const check = (id) => {
        valid(!visiting.has(id), 'Cyclic system unlock dependency')
        if (done.has(id)) return
        visiting.add(id)
        visit(byId.get(id).tree, ([kind, next]) => {
            if (kind === 12042) check(next)
        })
        visiting.delete(id)
        done.add(id)
    }
    for (const id of byId.keys()) check(id)
    const result = {
        byId,
        ids: [...byId.keys()].sort((a, b) => a - b),
        nodes: [...nodes.values()],
        tasks: [...tasks],
        entrusts: [...entrusts],
        messages: [...messages],
        usesHomeStage,
        hash: hash([...byId.values()].map((r) => [r.id, r.unlockCondi]).sort((a, b) => a[0] - b[0])),
    }
    models.set(tables, result)
    return result
}
function savedLockList(state) {
    const values = basicInfo(state).lock_system ?? []
    valid(
        Array.isArray(values) && values.every(positive) && new Set(values).size === values.length,
        'Saved system lock list is malformed',
    )
    return values
}
function projectLocks(state, values) {
    // Tick may use a shallow runtime fork. Never mutate a shared basic-info
    // object or persisted progress record before Store commits the draft.
    state.player = { ...state.player, basic_info: { ...state.player.basic_info, lock_system: [...values] } }
}
function star(state, id) {
    const value = readDraftField(state, 'entrust')?.records?.[id]?.entrust_star ?? 0
    valid(uint(value), 'Saved commission star progress is malformed')
    return value
}
function completedTask(state, id) {
    const records = readDraftField(state, 'taskRecords') ?? []
    valid(Array.isArray(records), 'Saved system unlock task history is malformed')
    const matching = records.filter((row) => row.task_id === id)
    valid(
        matching.every((row) => uint(row.count)),
        'Saved system unlock task count is malformed',
    )
    return matching.some((row) => row.count > 0)
}
function signature(m, state) {
    const level = basicInfo(state).lv
    valid(positive(level), 'Saved system unlock player level is malformed')
    return hash({
        level,
        homeStage: m.usesHomeStage ? homeStage(state) : undefined,
        nodes: m.nodes.map(([task, node]) => taskNodeFinishedCurrentAttempt(state, task, node)),
        tasks: m.tasks.map((id) => completedTask(state, id)),
        stars: m.entrusts.map((id) => star(state, id)),
        messages: m.messages.map((id) => battleMessageCount(state, id)),
    })
}
function evaluate(m, state, existing) {
    const open = new Set(existing),
        evaluating = new Set(),
        visited = new Set()
    const unlock = (id) => {
        if (open.has(id)) return true
        if (visited.has(id)) return false
        valid(!evaluating.has(id), 'Cyclic system unlock evaluation')
        evaluating.add(id)
        const node = (tree) => {
            if (tree.type === 'true') return true
            if (tree.type === 'and') return node(tree.left) && node(tree.right)
            if (tree.type === 'or') return node(tree.left) || node(tree.right)
            const [kind, a, b] = tree.values
            if (kind === 2004) return state.player.basic_info.lv >= a
            if (kind === 2007) return completedTask(state, a)
            if (kind === 11009) return homeStage(state) >= a
            if (kind === 12045) return taskNodeFinishedCurrentAttempt(state, a, b)
            if (kind === 12042) return unlock(a)
            if (kind === 13044) return star(state, a) >= b
            if (kind === 61009) return battleMessageCount(state, a) >= b
            ensure(false, 'Unknown compiled system unlock condition', ErrorCode.FunctionClosed)
        }
        const result = node(m.byId.get(id).tree)
        evaluating.delete(id)
        visited.add(id)
        if (result) open.add(id)
        return result
    }
    for (const id of m.ids) unlock(id)
    return [...open].sort((a, b) => a - b)
}

const invalidProgress = 'Saved system unlock progress is unavailable or malformed'
function matchesLockProjection(model, locks, open, opaque) {
    return (
        locks.length === model.ids.length - open.size + opaque.size &&
        locks.every((id) => (model.byId.has(id) ? !open.has(id) : opaque.has(id)))
    )
}
function checkedIds(values) {
    valid(Array.isArray(values) && values.every(positive), invalidProgress)
    const ids = new Set(values)
    valid(ids.size === values.length, invalidProgress)
    return ids
}
// A committed row is immutable and keeps its identity until it changes.
const checkedRows = new WeakMap()
const sealedProgress = (row) =>
    Object.isFrozen(row) &&
    [row.unlocked, row.opaqueLocked, row.retiredUnlocked ?? row.unlocked].every((ids) => Object.isFrozen(ids))
function readProgress(state) {
    const row = readDraftField(state, 'systemUnlockProgress'),
        mode = starterProfileMode(state),
        known = object(row) && checkedRows.get(row)
    if (known && known.row.profileMode === mode) return known
    valid(
        object(row) &&
            row.version === 1 &&
            row.profileMode === mode &&
            typeof row.sourceHash === 'string' &&
            /^[a-f0-9]{64}$/.test(row.sourceHash) &&
            uint(row.revision) &&
            typeof row.observedSignature === 'string',
        invalidProgress,
    )
    const open = checkedIds(row.unlocked),
        retired = checkedIds(row.retiredUnlocked ?? [])
    const opaque = checkedIds(row.opaqueLocked)
    valid(
        !row.opaqueLocked.some((id) => open.has(id) || retired.has(id)) && !row.unlocked.some((id) => retired.has(id)),
        'Saved system unlock identity sets conflict',
    )
    const progress = { row, open, opaque }
    if (sealedProgress(row)) checkedRows.set(row, progress)
    return progress
}
function priorProjection(state, row) {
    const locks = savedLockList(state),
        closed = new Set(locks),
        opaque = new Set(row.opaqueLocked)
    valid(
        row.opaqueLocked.every((id) => closed.has(id)) &&
            !row.unlocked.some((id) => closed.has(id)) &&
            !(row.retiredUnlocked ?? []).some((id) => closed.has(id)) &&
            (row.observedSignature !== 'all-open' || locks.every((id) => opaque.has(id))),
        'Saved system unlock projection conflicts with its prior source',
    )
    return locks
}

// One monotonic set owns progression. Native platform bans are a separate
//9871 mechanism; upOneLevel must not be invented as a normal-lock prerequisite.
export class SystemUnlocks {
    constructor(tables) {
        this.tables = tables
        this.model = model(tables)
    }
    inspect(state) {
        this.#checkDirectory(readProgress(state).row)
        return state.systemUnlockProgress
    }
    isUnlocked(state, id) {
        valid(positive(id) && this.model.byId.has(id), 'System access configuration is unavailable')
        return this.#checkedOpen(state).has(id)
    }
    accessFlags(state, ids) {
        const open = this.#checkedOpen(state)
        const flags = new Map()
        for (const id of ids) {
            valid(positive(id) && this.model.byId.has(id), 'System access configuration is unavailable')
            flags.set(id, open.has(id))
        }
        return flags
    }
    #checkedOpen(state) {
        const { row, open, opaque } = readProgress(state)
        this.#checkDirectory(row)
        const locks = basicInfo(state)?.lock_system
        valid(
            Array.isArray(locks) && locks.every(positive) && new Set(locks).size === locks.length,
            'Prepared system lock projection is malformed',
        )
        // readProgress already constructed and checked these identity sets.
        // Validate their exact complement without sorting or serializing it.
        valid(
            matchesLockProjection(this.model, locks, open, opaque),
            'Prepared system lock projection differs from its permanent state',
        )
        return open
    }
    #directories = new WeakSet()
    #checkDirectory(row) {
        if (this.#directories.has(row)) return row
        valid(row.sourceHash === this.model.hash, 'System unlock source needs preparation before current access')
        valid(
            row.unlocked.every((id) => this.model.byId.has(id)) &&
                row.opaqueLocked.every((id) => !this.model.byId.has(id)) &&
                (row.retiredUnlocked ?? []).every((id) => !this.model.byId.has(id)),
            'Saved system unlock directory membership is malformed',
        )
        if (sealedProgress(row)) this.#directories.add(row)
        return row
    }
    migrateSource(state, original) {
        const locks = priorProjection(state, original),
            current = this.model.byId,
            granted = new Set([...original.unlocked, ...(original.retiredUnlocked ?? [])]),
            seeded = [...granted].filter((id) => current.has(id))
        if (original.profileMode !== 'normal' && original.observedSignature === 'all-open') {
            const explicitClosed = new Set(locks)
            for (const id of this.model.ids) if (!explicitClosed.has(id)) seeded.push(id)
        }
        const unlocked = evaluate(this.model, state, [...new Set(seeded)]),
            retiredUnlocked = [...granted].filter((id) => !current.has(id)).sort((a, b) => a - b),
            opaqueLocked = locks.filter((id) => !current.has(id)).sort((a, b) => a - b)
        valid(original.revision < 0xffffffff, 'System unlock revision exhausted')
        const row = {
            ...original,
            sourceHash: this.model.hash,
            unlocked,
            retiredUnlocked,
            opaqueLocked,
            revision: original.revision + 1,
            observedSignature: unlocked.length === this.model.ids.length ? 'all-open' : signature(this.model, state),
        }
        valid(
            state.compatibilityDiagnostics === undefined || object(state.compatibilityDiagnostics),
            'System unlock archive metadata is malformed',
        )
        const archive = state.compatibilityDiagnostics?.systemUnlockSources,
            fingerprint = hash({ progress: original, lockSystem: locks }),
            key = `${original.sourceHash}:${this.model.hash}:${fingerprint}`,
            entry = {
                schemaVersion: 1,
                reason: 'catalogue-definition-changed',
                sourceBefore: original.sourceHash,
                sourceAfter: this.model.hash,
                progress: structuredClone(original),
                lockSystem: [...locks],
                fingerprint,
            }
        valid(archive === undefined || object(archive), 'System unlock source archive is malformed')
        valid(
            !archive?.[key] ||
                (object(archive[key]) &&
                    archive[key].sourceAfter === this.model.hash &&
                    hash({ progress: archive[key].progress, lockSystem: archive[key].lockSystem }) === fingerprint),
            'Conflicting system unlock source archive',
        )
        state.compatibilityDiagnostics = {
            ...state.compatibilityDiagnostics,
            systemUnlockSources: { ...archive, [key]: archive?.[key] ?? entry },
        }
        noticeSourceFingerprint('system-unlocks:directory', original.sourceHash, this.model.hash)
        return row
    }
    locked(row, open = new Set(row.unlocked)) {
        return [...this.model.ids.filter((id) => !open.has(id)), ...row.opaqueLocked].sort((a, b) => a - b)
    }
    prepare(state) {
        const mode = starterProfileMode(state),
            locks = savedLockList(state)
        if (state.systemUnlockProgress === undefined) {
            const unlocked =
                mode === 'normal'
                    ? evaluate(this.model, state, [])
                    : mode === 'sandbox'
                      ? this.model.ids
                      : this.model.ids.filter((id) => !locks.includes(id))
            state.systemUnlockProgress = {
                version: 1,
                profileMode: mode,
                sourceHash: this.model.hash,
                unlocked: [...unlocked],
                opaqueLocked: locks.filter((id) => !this.model.byId.has(id)),
                revision: 0,
                observedSignature:
                    unlocked.length === this.model.ids.length ? 'all-open' : signature(this.model, state),
            }
        } else if (readProgress(state).row.sourceHash !== this.model.hash) {
            state.systemUnlockProgress = this.migrateSource(state, state.systemUnlockProgress)
        } else {
            const row = { ...this.inspect(state) },
                next =
                    row.unlocked.length === this.model.ids.length
                        ? row.unlocked
                        : evaluate(this.model, state, row.unlocked)
            if (next.length !== row.unlocked.length) {
                valid(row.revision < 0xffffffff, 'System unlock revision exhausted')
                row.unlocked = next
                row.revision++
            }
            row.observedSignature = next.length === this.model.ids.length ? 'all-open' : signature(this.model, state)
            state.systemUnlockProgress = row
        }
        projectLocks(state, this.locked(this.inspect(state)))
        return state.player.basic_info.lock_system
    }
    observe(state) {
        const { row: pending, open, opaque } = readProgress(state)
        if (pending.sourceHash !== this.model.hash) {
            // A new directory is prepared at the real EnterGame boundary.
            // Pre-entry housekeeping must not emit premature10600 or mutate it.
            priorProjection(state, pending)
            return null
        }
        const original = this.#checkDirectory(pending),
            locks = savedLockList(state)
        // Both sets are unique and directory membership has been validated.
        // Check the exact complement without sorting or hashing mutable data.
        const mismatch = 'System lock projection differs from its saved progression'
        valid(matchesLockProjection(this.model, locks, open, opaque), mismatch)
        if (original.unlocked.length === this.model.ids.length) return null
        const current = signature(this.model, state)
        if (current === original.observedSignature) return null
        const row = { ...original }
        const next = evaluate(this.model, state, row.unlocked),
            ids = next.filter((id) => !open.has(id))
        row.observedSignature = current
        state.systemUnlockProgress = row
        if (!ids.length) return null
        valid(row.revision < 0xffffffff, 'System unlock revision exhausted')
        row.unlocked = next
        row.revision++
        // Keep the OLD public bitmap until every current-request packet has
        // been encoded. Otherwise auto5008 consumes the transition before10600.
        return { ids, before: this.locked(original, open), after: this.locked(row), revision: row.revision }
    }
    deliver(state, packets, plan, packet) {
        if (!plan) return packets
        const row = this.inspect(state)
        valid(
            plan.revision === row.revision &&
                hash([...savedLockList(state)].sort((a, b) => a - b)) === hash(plan.before) &&
                hash(this.locked(row)) === hash(plan.after),
            'System unlock delivery plan is stale',
        )
        const notification = packet('CSProtoUnLockSync', { unlock_id: plan.ids })
        projectLocks(state, plan.after)
        // Preserve existing ACK/task/push ordering. All encoded fact packets
        // still carry the old bitmap; future fullbasic snapshots use the final one.
        const delivered = [...packets, notification]
        // ModuleHero does not listen to the system-unlock event. Its hidden
        // formation button is rechecked on ESyncHeroServerDataList instead.
        // Publish this existing metadata AFTER10600, without switching teams
        // or inventing a guide-completion receipt.
        if (plan.ids.includes(4) && state.player.heros_info) {
            const { heros_info } = projectCurrentHeroes(this.tables, state, {
                heros_info: state.player.heros_info,
            })
            delivered.push(packet('CSProtoSyncPlayerData', { heros_info }))
        }
        return delivered
    }
}
export function systemUnlockRevision(state) {
    return readDraftField(state, 'systemUnlockProgress')?.revision ?? 0
}
export function systemUnlockPersistence(options = {}) {
    const previous = options.persistWhen
    return {
        ...options,
        persistWhen: (draft, base) =>
            systemUnlockRevision(draft) !== systemUnlockRevision(base) || !!previous?.(draft, base),
    }
}

// Call only in an own-player packet context. A foreign profile must keep its
// owner's data; an absent basic payload must not be invented for attr/bag deltas.
export function systemUnlockPlayerPacket(state, value) {
    if (!value?.basic_info || !readDraftField(state, 'systemUnlockProgress')) return value
    const owner = basicInfo(state).id,
        peer = value.basic_info.id
    if (peer !== undefined && String(peer) !== String(owner)) return value
    return { ...value, basic_info: { ...value.basic_info, lock_system: [...savedLockList(state)] } }
}
