import { readDraftField } from './query-draft.js'
import { requestStateWrite } from './request-writes.js'
import { sealSceneRows } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const rootMask = ~(0xffffffn << 32n)
const roots = new Map()
export function combatEnemyRoot(id) {
    const text = String(id)
    let root = roots.get(text)
    if (root !== undefined) return root
    root = null
    if (/^\d+$/.test(text)) {
        const value = BigInt(text)
        if ([3n, 4n, 7n].includes(value >> 56n)) root = (value & rootMask).toString()
    }
    // Pure arithmetic on the identifier. Bounded, since clients choose the text.
    if (text.length <= 20) {
        if (roots.size >= 4096) roots.clear()
        roots.set(text, root)
    }
    return root
}
function milliseconds(value) {
    const text = String(value ?? 0)
    ensure(
        /^\d+$/.test(text) && BigInt(text) <= 0xffffffffffffffffn,
        'Invalid combat activation timestamp',
        ErrorCode.GameConfig,
    )
    return BigInt(text)
}
function retiredRelations(graph, root) {
    if (!graph) return graph
    const affected = (id) => (typeof root === 'string' ? combatEnemyRoot(id) === root : root.has(combatEnemyRoot(id)))
    return Object.fromEntries(
        Object.entries(graph).map(([kind, nodes]) => [
            kind,
            Object.fromEntries(
                Object.entries(nodes).flatMap(([id, info]) => {
                    if (kind === 'objects' && affected(id)) return []
                    const next = {
                        ...info,
                        target_obj_ids: info.target_obj_ids.filter((id) => !affected(id)),
                    }
                    return next.target_obj_ids.length || next.player_obj_ids.length ? [[id, next]] : []
                }),
            ),
        ]),
    )
}

// A real scene reconstruction creates fresh World-state groups. Remove only
// their old relations; accepted life states and reward history stay intact.
export function clearCombatGroupRelations(state, roots) {
    if (state.combat?.map_id !== state.world.map_id || !roots.length) return
    ensure(
        roots.every((root) => combatEnemyRoot(root) === root),
        'Invalid reconstructed enemy group identity',
        ErrorCode.GameConfig,
    )
    state.combat.hatred = retiredRelations(state.combat.hatred, new Set(roots))
}

// A scene constructs many distinct roots in one pass. Keep only the
// membership keys for that pass; HP, pack and generation must be read
// from the current battle because an activation can replace its rows.
export function indexCombatGroupMembers(battle) {
    const groups = new Map()
    for (const rows of [battle.entities, battle.enemyTerminals]) {
        if (!rows) continue
        for (const id of Object.keys(rows)) {
            const root = combatEnemyRoot(id)
            if (!root) continue
            let ids = groups.get(root)
            if (!ids) groups.set(root, (ids = new Set()))
            ids.add(id)
        }
    }
    return groups
}

// Call only from an authoritative group activation/projection. scopeKey comes
// from the admitted run/scene identity, not a request-supplied generation.
// A true->false->true active edge is a new wave even with identical UID/pack.
export function activateCombatGroup(
    state,
    {
        root,
        scopeKey,
        packIds,
        active = true,
        activatedAtMs = 0,
        adoptExisting = false,
        sourceKind = 'explicit',
        groupMembers,
    },
) {
    const battle = state.combat
    ensure(
        battle?.map_id === state.world.map_id &&
            combatEnemyRoot(root) === String(root) &&
            typeof scopeKey === 'string' &&
            scopeKey.length > 0 &&
            scopeKey.length <= 512 &&
            Array.isArray(packIds) &&
            packIds.length > 0 &&
            packIds.length <= 256 &&
            packIds.every(positive) &&
            typeof active === 'boolean' &&
            ['explicit', 'runtime', 'task', 'playable'].includes(sourceKind),
        'Invalid authoritative combat group activation',
        ErrorCode.GameConfig,
    )
    const previous = battle.enemyActivations?.[root]
    const members = groupMembers
        ? (groupMembers.get(root) ?? [])
        : new Set(
              [...Object.keys(battle.entities), ...Object.keys(battle.enemyTerminals ?? {})].filter(
                  (id) => combatEnemyRoot(id) === root,
              ),
          )
    let sourceMismatch = false
    for (const id of members) {
        const pack = packIds[Number((BigInt(id) >> 32n) & 0xffffffn)]
        const current = battle.entities[id]?.pack_id,
            terminal = battle.enemyTerminals?.[id]?.pack_id
        if ((positive(current) && current !== pack) || (positive(terminal) && terminal !== pack)) {
            sourceMismatch = true
            break
        }
    }
    const replaced =
        !!previous &&
        (previous.scopeKey !== scopeKey ||
            previous.packIds.length !== packIds.length ||
            previous.packIds.some((id, index) => id !== packIds[index]) ||
            (!previous.active && active) ||
            sourceMismatch)
    let activation = previous
    if (!previous || replaced) {
        const generation = battle.nextEnemyGeneration ?? 1
        ensure(
            positive(generation) && generation < 0xffffffff,
            'Combat enemy activation generation exhausted',
            ErrorCode.GameConfig,
        )
        battle.nextEnemyGeneration = generation + 1
        let barrier = milliseconds(activatedAtMs)
        const runtimeBarrier = milliseconds(battle.runtimeActivatedAtMs)
        if (runtimeBarrier > barrier) barrier = runtimeBarrier
        if ((replaced || sourceMismatch || !adoptExisting) && battle.last_base_time !== undefined) {
            const causal = milliseconds(battle.last_base_time) + 1n
            if (causal > barrier) barrier = causal
        }
        activation = {
            scopeKey,
            packIds: [...packIds],
            active,
            generation,
            activatedAtMs: barrier.toString(),
            sourceKind,
        }
        if (replaced || sourceMismatch || !adoptExisting) {
            battle.entities = Object.fromEntries(
                Object.entries(battle.entities).filter(([id]) => combatEnemyRoot(id) !== root),
            )
            battle.enemyTerminals = Object.fromEntries(
                Object.entries(battle.enemyTerminals ?? {}).filter(([id]) => combatEnemyRoot(id) !== root),
            )
            battle.completedRelationGroups = { ...battle.completedRelationGroups }
            delete battle.completedRelationGroups[root]
            battle.hatred = retiredRelations(battle.hatred, root)
            if (active) {
                const pending = { ...battle.enemyAlivePending }
                for (let slot = 0; slot < packIds.length; slot++)
                    pending[(BigInt(root) | (BigInt(slot) << 32n)).toString()] = { generation, pack_id: packIds[slot] }
                battle.enemyAlivePending = pending
            }
        }
    } else if (previous.active !== active || previous.sourceKind !== sourceKind)
        activation = { ...previous, active, sourceKind }
    if (activation !== previous) battle.enemyActivations = { ...battle.enemyActivations, [root]: activation }
    if (!previous && adoptExisting) {
        for (const id of members) {
            const entity = battle.entities[id]
            if (
                entity?.hp === 0 &&
                entity.alive_state === 1 &&
                !entity.captured &&
                activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] === entity.pack_id
            )
                recordCombatEnemyDeath(state, id, entity)
        }
    }
    // Rehydrate this group's compact terminal facts before a scene projector
    // reads the bounded entity cache. Unrelated cache entries stay bounded.
    let copied = false
    for (let slot = 0; slot < activation.packIds.length; slot++) {
        const id = (BigInt(root) | (BigInt(slot) << 32n)).toString(),
            terminal = battle.enemyTerminals?.[id]
        if (!terminal || terminal.generation !== activation.generation || activation.packIds[slot] !== terminal.pack_id)
            continue
        const cached = battle.entities[id]
        if (cached?.hp === 0 && cached.alive_state === 1 && cached.pack_id === terminal.pack_id) continue
        if (!copied) {
            battle.entities = { ...battle.entities }
            copied = true
        }
        if (!cached && Object.keys(battle.entities).length >= 512)
            delete battle.entities[Object.keys(battle.entities)[0]]
        battle.entities[id] = { ...terminal }
    }
    return activation
}

// Identity-only presentation journal: it is not a death/HP ledger. A new
// legitimate runtime can clear old client hp0 sync blocks for known fixed IDs.
export function rememberCombatEnemyPresentation(state, id, packId, batch) {
    const root = combatEnemyRoot(id),
        kind = root ? BigInt(root) >> 56n : 0n,
        battle = state.combat
    if (![3n, 4n].includes(kind) || !battle?.runtimeEpoch) return
    const view = readDraftField(state, 'combatEnemyPresentations')
    const previous = view?.[battle.map_id]?.[id]
    if (previous?.runtimeEpoch === battle.runtimeEpoch && previous.pack_id === packId) return
    const entry = { runtimeEpoch: battle.runtimeEpoch, pack_id: packId }
    if (batch) batch[id] = entry
    else applyEnemyPresentations(state, { [id]: entry })
}

// A creation batch admits unique GUIDs within one runtime. Detach its map
// once, without retaining a mutable buffer in the player or the row index.
export function applyEnemyPresentations(state, changes) {
    const ids = Object.keys(changes)
    if (!ids.length) return
    const view = readDraftField(state, 'combatEnemyPresentations')
    const map = state.combat.map_id
    // A pending mutable generation must detach before sharing any descendants.
    const maps = Object.isFrozen(view) ? (view ?? {}) : state.combatEnemyPresentations
    const actors = maps[map] ?? {}
    const next = sealSceneRows(actors, { ...actors, ...changes }, ids)
    // Spreading the map directory would open every historical region.
    const descriptors = Object.getOwnPropertyDescriptors(maps)
    descriptors[map] = {
        value: next,
        enumerable: true,
        writable: true,
        configurable: true,
    }
    const directory = Object.defineProperties({}, descriptors)
    // Sealed regions only: the next scene can borrow it instead of copying all.
    if (Object.isFrozen(view) && Object.isFrozen(next)) Object.freeze(directory)
    state.combatEnemyPresentations = directory
    requestStateWrite(state, 'combatEnemyPresentations.' + map)
}

export function recordCombatEnemyDeath(state, id, entity) {
    const battle = state.combat,
        root = combatEnemyRoot(id),
        activation = battle?.enemyActivations?.[root]
    if (!activation || entity.npc_duel || entity.captured) return
    ensure(
        entity.hp === 0 &&
            entity.alive_state === 1 &&
            activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] === entity.pack_id,
        'Invalid authoritative combat terminal fact',
        ErrorCode.GameConfig,
    )
    const value = {
        uuid: String(id),
        generation: activation.generation,
        pack_id: entity.pack_id,
        config_id: entity.config_id,
        hp: 0,
        alive_state: 1,
        sp: entity.sp ?? 0,
        level: entity.level,
        max_hp: entity.max_hp,
        ...(entity.hp_phases ? { hp_phases: [...entity.hp_phases] } : {}),
        object_id: entity.object_id,
        slot: entity.slot,
        group_size: entity.group_size,
        updated_at: entity.updated_at,
        ...(entity.final_blow_guid ? { final_blow_guid: entity.final_blow_guid } : {}),
    }
    battle.enemyTerminals = { ...battle.enemyTerminals, [id]: value }
}

export function combatEnemyReportIsCurrent(state, id, eventTime) {
    const battle = state.combat,
        activation = battle?.enemyActivations?.[combatEnemyRoot(id)]
    if (!activation) return true
    if (!activation.active) return false
    return milliseconds(eventTime) >= milliseconds(activation.activatedAtMs)
}

function terminalState(battle, id, entity, terminal) {
    if (!terminal) return entity
    const activation = readDraftField(battle, 'enemyActivations')?.[combatEnemyRoot(id)]
    if (
        activation?.generation === terminal.generation &&
        activation.packIds[Number((BigInt(id) >> 32n) & 0xffffffn)] === terminal.pack_id &&
        (!entity || entity.pack_id === terminal.pack_id)
    )
        return { ...entity, ...terminal }
    return entity
}

// Read only. Resolve the current generation each time, including after an
// activation or a terminal update earlier in the same request.
export function combatEntityView(battle, id) {
    if (!battle) return
    return terminalState(
        battle,
        id,
        readDraftField(battle, 'entities')?.[id],
        readDraftField(battle, 'enemyTerminals')?.[id],
    )
}
export function combatEntityStates(battle, { readOnly = false } = {}) {
    // Scene publication only reads these rows. Do not open private editable
    // dictionaries simply to reconstruct the already accepted life view.
    const result = { ...(readOnly ? readDraftField(battle, 'entities') : battle?.entities) }
    const terminals = readOnly ? readDraftField(battle, 'enemyTerminals') : battle?.enemyTerminals
    for (const [id, terminal] of Object.entries(terminals ?? {})) {
        const value = terminalState(battle, id, result[id], terminal)
        if (value !== result[id]) result[id] = value
    }
    return result
}
