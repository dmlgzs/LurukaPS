import { readDraftField } from './query-draft.js'
import { trackedRows } from './dirty-rows.js'
import { randomInt as defaultRandom } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { worldCondition } from './handlers/world-objects.js'
import { worldSearchVisible } from './world-search-visible.js'
import { wildBirthBatch } from './wild-births.js'
import { WorldObjectCatalog } from './world-objects.js'
import { worldView, putWorld, worldSource } from './world-object-draft.js'
import { combatState } from './combat-state.js'
import { publishCombatEnemyActivations } from './handlers/world-combat.js'
import {
    activateCombatGroup,
    indexCombatGroupMembers,
    combatEnemyRoot,
    combatEntityView,
    clearCombatGroupRelations,
} from './combat-enemy-lifecycle.js'

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const indices = new WeakMap(),
    verified = new WeakMap(),
    definitions = new WeakMap(),
    rosters = new WeakMap(),
    warned = new Set()
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
function warn(map, id, reason) {
    const key = `${map}:${id}:${reason}`
    if (warned.has(key)) return
    warned.add(key)
    if (warned.size > 256) warned.delete(warned.values().next().value)
    console.warn(
        '[random-habitat] ' + JSON.stringify({ map, objectId: id, reason, action: 'preserve-unavailable-source' }),
    )
}
function pool(tables, text) {
    valid(typeof text === 'string', 'Random habitat pool is malformed')
    if (!text) return []
    const seen = new Set()
    return text.split('|').map((part) => {
        const [kind, values, ...extra] = part.split('#'),
            type = Number(kind)
        valid(
            !extra.length && /^\d+$/.test(kind) && uint(type) && !seen.has(type),
            'Random habitat pool type is malformed',
        )
        seen.add(type)
        valid(typeof values === 'string' && /^\d+(,\d+)+$/.test(values), 'Random habitat pool choices are malformed')
        const fields = values.split(',').map(Number),
            choices = []
        valid(fields.length % 2 === 0 && fields.every(uint), 'Random habitat weights are malformed')
        for (let i = 0; i < fields.length; i += 2) {
            const id = fields[i],
                weight = fields[i + 1]
            if (id) valid(tables.find('world_enemy_group', id), 'Random habitat group is unavailable')
            choices.push({ id, weight })
        }
        const total = choices.reduce((sum, row) => sum + row.weight, 0)
        valid(
            Number.isSafeInteger(total) && total > 0 && total < 2 ** 48,
            'Random habitat pool has no supported weight',
        )
        return { type, choices, total }
    })
}
function definition(tables, id) {
    let cache = definitions.get(tables)
    if (!cache) definitions.set(tables, (cache = new Map()))
    if (cache.has(id)) return cache.get(id)
    const raw = tables.find('world_enemy_group_random', id)
    valid(raw && typeof raw.commonCondition === 'string', 'Random habitat definition is unavailable')
    const result = {
        id,
        common: raw.commonCondition,
        normal: pool(tables, raw.enemyGroupRandom),
        complete: pool(tables, raw.conditionCompleteEnemyGroup),
    }
    valid(result.normal.length, 'Random habitat normal pool is empty')
    cache.set(id, result)
    return result
}
function packs(tables, id) {
    if (!id) return []
    let cache = rosters.get(tables)
    if (!cache) rosters.set(tables, (cache = new Map()))
    if (cache.has(id)) return cache.get(id)
    const group = tables.find('world_enemy_group', id)
    valid(group && typeof group.enemyList === 'string', 'Random habitat selected group is missing')
    ensure(!group.appearCondition, 'Random habitat scalar appearance model requires support', ErrorCode.FunctionClosed)
    const result = group.enemyList.split('|').map(Number)
    valid(
        result.length > 0 &&
            result.length <= 256 &&
            result.every((id) => positive(id) && tables.find('enemy_pack', id)),
        'Random habitat roster is unavailable',
    )
    valid(positive(group.displayCount), 'Random habitat display capacity is malformed')
    // displayCount limits the world display list, not the selected battle
    // roster. EnterBattle060086a8/ProcessBatch060087bb use the whole roster.
    cache.set(id, result)
    return result
}
// RandomEnemyGroupSync.RandomEnemyGroupId maps five clock periods to two masks.
const periodMask = (period) => (period < 8 ? 1 : 2)
function groupForPeriod(groups, period) {
    const mask = periodMask(period)
    return groups.find((row) => row.type === 0 || (row.type & mask) !== 0)?.group_id ?? 0
}
function displaySlots(tables, groupId, roster) {
    const count = tables.find('world_enemy_group', groupId)?.displayCount ?? 0
    return roster.slice(0, count).map((_, i) => i)
}

// A remote map will reselect the period on entry. Reuse its published
// choices without running the spawner or carrying across retired members.
export function remoteHabitatGroup(tables, managed, completed, period) {
    const { group, source } = managed
    const model = definition(tables, source.definition_id)
    const pool = completed && model.complete.length ? 'complete' : 'normal'
    if (source.pool !== pool) return null // admission must first draw the new pool
    const id = groupForPeriod(group.random_groups, period)
    if (!id) return null
    if (id === managed.groupId) return group
    return { record_group_id: id, world_indexes: displaySlots(tables, id, packs(tables, id)) }
}
function sameSelection(group, previous, period) {
    return (
        periodMask(previous) === periodMask(period) ||
        groupForPeriod(group.random_groups, period) === group.record_group_id
    )
}
function checkGroups(tables, model, groups) {
    valid(Array.isArray(groups) && groups.length === model.length, 'Random habitat choices are incomplete')
    const sizes = new Set()
    groups.forEach((row, index) => {
        const source = model[index]
        valid(
            object(row) &&
                row.type === source.type &&
                uint(row.group_id) &&
                source.choices.some((choice) => choice.id === row.group_id && choice.weight > 0),
            'Random habitat choice is outside its declared pool',
        )
        if (row.group_id) sizes.add(packs(tables, row.group_id).length)
    })
    // A single wire slot array is shared by these simultaneous time choices.
    // All current multi-type selections have one roster size. A new layout
    // requires an explicit model, not silently truncating a time variant.
    ensure(sizes.size <= 1, 'Random habitat time choices have different slot layouts', ErrorCode.FunctionClosed)
}
export function managedRandomHabitat(tables, randomId, record) {
    const source = record?.claims?.random_habitat
    if (source === undefined) return null // Retained explicit legacy snapshots keep their existing reader path.
    valid(
        object(source) &&
            source.version === 1 &&
            source.definition_id === randomId &&
            positive(source.generation) &&
            positive(source.scene_epoch) &&
            uint(source.period) &&
            ['normal', 'complete'].includes(source.pool),
        'Managed random habitat source is malformed',
    )
    const group = record.expand_data?.random_battle_group,
        model = definition(tables, randomId)
    valid(
        object(group) && uint(group.record_group_id) && Array.isArray(group.world_indexes),
        'Managed random habitat declaration is malformed',
    )
    const selectedPool = source.pool === 'complete' && model.complete.length ? model.complete : model.normal
    checkGroups(tables, selectedPool, group.random_groups)
    valid(
        group.record_group_id === groupForPeriod(group.random_groups, source.period),
        'Random habitat selected group does not match its declared period',
    )
    const roster = packs(tables, group.record_group_id)
    valid(
        group.world_indexes.length <= (tables.find('world_enemy_group', group.record_group_id)?.displayCount ?? 0) &&
            group.world_indexes.every((slot) => uint(slot) && slot < roster.length) &&
            new Set(group.world_indexes).size === group.world_indexes.length,
        'Random habitat slots are malformed',
    )
    return { source, group, roster, groupId: group.record_group_id }
}
export function inactiveRandomHabitatGroup(tables, state, id) {
    const root = rootId(id),
        runtime = state.worldHabitatRuntime
    if (!root || state.sharedTeamRun || runtime?.map_id !== state.world.map_id) return null
    const objectId = Number(BigInt(id) & 0xffffffffn),
        row = mapRows(tables, runtime.map_id).byId.get(objectId)
    if (!row) return null
    const record = worldView(state)?.[`${runtime.map_id}:${objectId}`]
    if (!record?.claims?.random_habitat || record.claims.random_habitat.scene_epoch !== runtime.scene_epoch) return null
    const selected = managedRandomHabitat(tables, row.expandId, record)
    if (!selected || selected.groupId) return null
    const activation = state.combat?.map_id === runtime.map_id ? state.combat.enemyActivations?.[root] : null
    const previousCount =
        activation?.active === false &&
        activation.scopeKey === `random:${runtime.map_id}:${objectId}:${selected.source.generation}`
            ? activation.packIds.length
            : 0
    const count = Math.max(
        previousCount,
        ...selected.group.random_groups.map((group) => packs(tables, group.group_id).length),
    )
    const slot = Number((BigInt(id) >> 32n) & 0xffffffn)
    if (!count || slot >= count) return null
    return {
        root,
        members: Array.from({ length: count }, (_, slot) => (BigInt(root) | (BigInt(slot) << 32n)).toString()),
    }
}
function mapRows(tables, map) {
    let cache = indices.get(tables)
    if (!cache) indices.set(tables, (cache = new Map()))
    if (cache.has(map)) return cache.get(map)
    let rows
    try {
        rows = tables.get('worldmap_' + map)
    } catch (error) {
        if (error.code !== 'ENOENT') throw error
        rows = []
    }
    const entries = [],
        taskGates = new Map()
    for (const row of rows) {
        const spawner = tables.find('world_spawner', row.spawnerId)
        if (spawner?.objectType === 51) entries.push(row)
        if (
            !row.appearCond ||
            !/^(?:12045#[1-9]\d*#[1-9]\d*|2007#[1-9]\d*)$/.test(row.appearCond) ||
            ![50, 51].includes(spawner?.objectType) ||
            row.disappearCond ||
            row.referObject ||
            row.isstory ||
            row.initStatus ||
            row.initialCompleteState ||
            row.fsm ||
            row.blueprint ||
            row.statusReward ||
            spawner.fsm ||
            spawner.blueprint
        )
            continue
        let gate = taskGates.get(row.appearCond)
        if (!gate) taskGates.set(row.appearCond, (gate = { fixed: [], random: [] }))
        if (spawner.objectType === 51) gate.random.push(row.id)
        else gate.fixed.push(row)
    }
    const result = { entries, byId: new Map(entries.map((row) => [row.id, row])), taskGates }
    cache.set(map, result)
    return result
}
function sameScope(scope, runtime, source) {
    return scope?.scene_epoch === runtime.scene_epoch && scope.habitat_generation === source.generation
}
function rootId(id) {
    return /^[1-9]\d*$/.test(String(id)) && BigInt(id) >> 56n === 3n ? combatEnemyRoot(id) : null
}
// A refresh may retire a group and replace the lease directory midway.
// Build each directory index once per identity, only for this pass.
function groupRows() {
    let last, groups
    return (rows, root) => {
        if (!rows) return []
        if (last !== rows) {
            last = rows
            groups = new Map()
            for (const id of Object.keys(rows)) {
                const key = rootId(id)
                if (!key) continue
                if (!groups.has(key)) groups.set(key, [])
                groups.get(key).push(id)
            }
        }
        return groups.get(root) ?? []
    }
}
function locked(state, root, runtime, source, leaseIds, sceneIds) {
    const battle = state.combat
    if (battle?.map_id !== state.world.map_id) return false
    const agents = readDraftField(state, 'worldObjectAoi')?.agents
    let released = false
    for (const id of leaseIds(agents, root)) {
        if (!sameScope(agents[id].habitat_scope, runtime, source)) continue
        released = agents[id].active === false
        if (!released) break
    }
    if (released) return false
    let worldSequence = 0
    const scenes = readDraftField(battle, 'monsterScenes')
    for (const id of sceneIds(scenes, root)) {
        const row = scenes[id]
        if (!sameScope(row.habitat_scope, runtime, source)) continue
        if ([0, 2].includes(row.scene)) worldSequence = Math.max(worldSequence, row.habitat_scope.sequence ?? 0)
        const life = combatEntityView(battle, id)
        const lease = agents?.[id]
        if (
            [1, 3].includes(row.scene) &&
            life?.hp !== 0 &&
            !life?.captured &&
            !(sameScope(lease?.habitat_scope, runtime, source) && lease.active === false)
        )
            return true
    }
    const relation = battle.habitatRelationScopes?.[root]
    return sameScope(relation, runtime, source) && relation.sequence > worldSequence
}
function nextSequence(battle) {
    const next = (battle.habitatLockSequence ?? 0) + 1
    valid(Number.isSafeInteger(next) && next > 0, 'Random habitat telemetry sequence is exhausted')
    battle.habitatLockSequence = next
    return next
}
export function randomHabitatActorScope(c, id, sequence = false) {
    const root = rootId(id),
        runtime = c.state.worldHabitatRuntime
    if (!root || runtime?.map_id !== c.state.world.map_id) return undefined
    const objectId = Number(BigInt(id) & 0xffffffffn),
        source = worldView(c.state)?.[`${runtime.map_id}:${objectId}`]?.claims?.random_habitat
    if (!source || source.scene_epoch !== runtime.scene_epoch) return undefined
    return {
        scene_epoch: runtime.scene_epoch,
        habitat_generation: source.generation,
        ...(sequence ? { sequence: nextSequence(c.state.combat) } : {}),
    }
}
export function recordRandomHabitatRelation(c, ids, inc) {
    if (!inc) return
    const scopes = { ...c.state.combat.habitatRelationScopes }
    let changed = false
    for (const id of new Set(ids)) {
        const scope = randomHabitatActorScope(c, id, true)
        if (!scope) continue
        scopes[rootId(id)] = scope
        changed = true
    }
    if (changed) c.state.combat.habitatRelationScopes = scopes
}
function retireActorCache(state, roots) {
    if (!roots.size) return
    const battle = state.combat
    const retired = (id) => roots.has(rootId(id))
    battle.skills = Object.fromEntries(Object.entries(battle.skills ?? {}).filter(([id]) => !retired(id)))
    battle.bullets = Object.fromEntries(Object.entries(battle.bullets ?? {}).filter(([, row]) => !retired(row.unit_id)))
    battle.elements = Object.fromEntries(
        Object.entries(battle.elements ?? {}).filter(
            ([, row]) => !retired(row.tar_id) && !retired(row.buff?.creator_id),
        ),
    )
    if (state.worldObjectAoi?.scene?.map_id === state.world.map_id)
        state.worldObjectAoi = {
            ...state.worldObjectAoi,
            agents: Object.fromEntries(
                Object.entries(state.worldObjectAoi.agents).map(([id, row]) => [
                    id,
                    retired(id) ? { ...row, active: false } : row,
                ]),
            ),
        }
}
function choose(model, randomInt) {
    return model.map((pool) => {
        const candidates = pool.choices.filter((row) => row.weight > 0)
        let selected = candidates[0]
        if (candidates.length > 1) {
            let draw = randomInt(pool.total)
            valid(Number.isSafeInteger(draw) && draw >= 0 && draw < pool.total, 'Random habitat draw is invalid')
            for (const row of candidates) {
                if (draw < row.weight) {
                    selected = row
                    break
                }
                draw -= row.weight
            }
        }
        return { type: pool.type, group_id: selected.id }
    })
}
// AOIItemAppearCond listens to task changes in the current scene. Admit only
// newly visible sites and leave existing combat, capture and respawn owners alone.
function openedTaskSites(c, index, previous) {
    const { state, tables } = c
    if (!previous || previous.world?.map_id !== state.world.map_id) return
    let opened
    for (const [gate, sites] of index.taskGates) {
        if (!worldCondition(gate, state, tables) || worldCondition(gate, previous, tables)) continue
        opened ??= { fixed: [], random: new Set() }
        opened.fixed.push(...sites.fixed)
        for (const id of sites.random) opened.random.add(id)
    }
    return opened
}

export function refreshRandomHabitats(
    c,
    {
        initialize = false,
        sceneReset = false,
        publish = true,
        before = false,
        rebirthIds,
        beforeRebirth,
        previousTasks,
    } = {},
) {
    const state = c.state,
        map = state.world.map_id
    if (state.sharedTeamRun || c.tables.find('world_city', map)?.type !== 1) return []
    const index = mapRows(c.tables, map)
    // A timed respawn owns one known habitat. Preserve table order for
    // multi-object and general refreshes because it determines RNG order.
    const rows =
        rebirthIds?.size === 1 && !sceneReset
            ? [index.byId.get(rebirthIds.values().next().value)].filter(Boolean)
            : index.entries
    const opened = openedTaskSites(c, index, previousTasks)
    if (!rows.length && !opened) return []
    let birth
    const oldRuntime = readDraftField(state, 'worldHabitatRuntime')
    valid(
        oldRuntime === undefined ||
            (object(oldRuntime) && oldRuntime.version === 1 && positive(oldRuntime.scene_epoch)),
        'Random habitat runtime is malformed',
    )
    const runtime = {
        version: 1,
        map_id: map,
        scene_epoch: (oldRuntime?.scene_epoch ?? 0) + (sceneReset || !oldRuntime || oldRuntime.map_id !== map ? 1 : 0),
    }
    valid(positive(runtime.scene_epoch), 'Random habitat scene epoch is exhausted')
    if (
        oldRuntime?.version !== runtime.version ||
        oldRuntime.map_id !== runtime.map_id ||
        oldRuntime.scene_epoch !== runtime.scene_epoch
    )
        state.worldHabitatRuntime = runtime
    if (sceneReset)
        clearCombatGroupRelations(
            state,
            rows
                .filter((row) => worldView(state)?.[`${map}:${row.id}`]?.claims?.random_habitat)
                .map((row) => ((3n << 56n) | BigInt(row.id)).toString()),
        )
    const period = state.world.weather ?? 0
    valid(uint(period), 'Random habitat synchronized period is malformed')
    const updates = [],
        leaseIds = groupRows(),
        sceneIds = groupRows(),
        replacements = new Set(),
        retired = new Set(),
        conditions = new Map()
    let catalog, groupMembers
    for (const row of rows) {
        if (rebirthIds && !rebirthIds.has(row.id)) continue
        const rebuilding = rebirthIds?.has(row.id) === true
        const key = `${map}:${row.id}`,
            objects = worldView(state),
            record = objects?.[key]
        if (record?.expand_data?.dynamic_obj) continue
        if (
            !rebuilding &&
            !initialize &&
            !record?.claims?.random_habitat &&
            record?.active !== true &&
            (record || !opened?.random.has(row.id))
        )
            continue
        if (
            !worldSearchVisible(row, rebuilding ? { ...record, active: true, complete: false } : record, state, {
                tables: c.tables,
            })
        )
            continue
        // Existing explicit unowned declarations are not silently relabelled,
        // rerolled or repaired from a different provenance.
        if (!rebuilding && record?.expand_data?.random_battle_group && !record.claims?.random_habitat) continue
        let prepared
        try {
            valid(
                record === undefined ||
                    (object(record) &&
                        (record.active === undefined || typeof record.active === 'boolean') &&
                        (record.complete === undefined || typeof record.complete === 'boolean') &&
                        (record.expand_data === undefined || object(record.expand_data)) &&
                        (record.claims === undefined || object(record.claims))),
                'Random habitat saved record is malformed',
            )
            valid(
                [0, 1].includes(row.initStatus) && [0, 1].includes(row.initialCompleteState),
                'Random habitat initial state is malformed',
            )
            const model = definition(c.tables, row.expandId),
                old = record?.claims?.random_habitat
            if (!conditions.has(model.common))
                conditions.set(model.common, !model.common ? false : worldCondition(model.common, state, c.tables))
            const tag = conditions.get(model.common) && model.complete.length ? 'complete' : 'normal'
            // world.weather holds the live clock. The habitat's period is the
            // one that selected this group, not another clock to persist.
            const samePool = !rebuilding && old?.pool === tag && old.scene_epoch === runtime.scene_epoch
            if (
                samePool &&
                verified.get(record) === model &&
                sameSelection(record.expand_data.random_battle_group, old.period, period)
            )
                continue
            const current = old ? managedRandomHabitat(c.tables, row.expandId, record) : null
            if (samePool && current && sameSelection(current.group, old.period, period)) {
                // Rows this request did not touch are still those of the save.
                const saved = worldSource(objects)
                if (trackedRows(saved) && Object.isFrozen(record) && saved[key] === record) verified.set(record, model)
                continue
            }
            const root = ((3n << 56n) | BigInt(row.id)).toString()
            if (
                current &&
                !sceneReset &&
                !rebuilding &&
                locked(state, root, runtime, current.source, leaseIds, sceneIds)
            )
                continue
            const groups =
                current && old.pool === tag && !rebuilding
                    ? current.group.random_groups
                    : choose(model[tag], c.randomInt ?? defaultRandom)
            checkGroups(c.tables, model[tag], groups)
            const groupId = groupForPeriod(groups, period),
                roster = packs(c.tables, groupId)
            const replacement = !!current && (current.groupId !== groupId || rebuilding)
            const source = {
                ...old,
                version: 1,
                definition_id: row.expandId,
                generation: (old?.generation ?? 0) + (!old || replacement ? 1 : 0),
                scene_epoch: runtime.scene_epoch,
                period,
                pool: tag,
            }
            valid(positive(source.generation), 'Random habitat generation is exhausted')
            const previousGroup = current?.group ?? {},
                { monsters, ...retained } = previousGroup
            const group = {
                ...(replacement ? {} : retained),
                random_groups: groups.map((row) => ({ ...row })),
                record_group_id: groupId,
                // SetDisplaySlots060086b2 defaults to the first display slots.
                // Keep all selected members in the battle roster, independently
                // of this bounded world presentation list.
                world_indexes:
                    replacement || !current
                        ? displaySlots(c.tables, groupId, roster)
                        : [...current.group.world_indexes],
                ...(!replacement && monsters ? { monsters } : {}),
            }
            const next = {
                ...record,
                obj_id: row.id,
                pos: record?.pos ?? (catalog ??= new WorldObjectCatalog(c.tables)).object(map, row.id).pos,
                active: rebuilding ? true : (record?.active ?? row.initStatus === 0),
                complete: rebuilding ? false : (record?.complete ?? !!row.initialCompleteState),
                time: rebuilding ? c.now : (record?.time ?? c.now),
                next_time: rebuilding ? 0 : (record?.next_time ?? 0),
                expand_data: { ...record?.expand_data, random_battle_group: group },
                claims: { ...record?.claims, random_habitat: source },
            }
            prepared = { next, root, roster, current, replacement, source, groupId }
        } catch (error) {
            if (![ErrorCode.GameConfig, ErrorCode.FunctionClosed].includes(error.code)) throw error
            warn(map, row.id, error.message)
            continue
        }
        // No recoverable per-row catch surrounds mutation or activation. A
        // damaged combat ledger/encoding must abort the player transaction.
        {
            const { root, roster, current, replacement, source, groupId } = prepared
            let next = prepared.next
            if (rebuilding) beforeRebirth?.(next.obj_id)
            if (groupId && (!current || replacement)) {
                birth ??= wildBirthBatch(c)
                next = birth?.(row, next, replacement || rebuilding) ?? next
            }
            if (worldView(state) == null) state.worldObjects = {}
            putWorld(state, key, next)
            const battle = combatState(state, c.now),
                active = battle.enemyActivations?.[root]
            const activationPacks = roster.length ? roster : current?.roster
            if (activationPacks?.length) {
                const scopeKey = `random:${map}:${row.id}:${source.generation}`
                if (!active || active.scopeKey !== scopeKey) {
                    if (replacement) retired.add(root)
                    // Each row owns one distinct root. Other roots keep their
                    // member keys while this scene is being refreshed.
                    if (rows.length > 1 && !beforeRebirth) groupMembers ??= indexCombatGroupMembers(battle)
                    activateCombatGroup(state, {
                        root,
                        groupMembers,
                        scopeKey,
                        packIds: activationPacks,
                        active: groupId > 0,
                        activatedAtMs: c.now * 1000,
                        adoptExisting: !replacement && !rebirthIds?.has(next.obj_id),
                        sourceKind: 'explicit',
                    })
                }
            }
            const wireChanged =
                !current ||
                replacement ||
                current.group.random_groups.length !== next.expand_data.random_battle_group.random_groups.length ||
                current.group.random_groups.some((row, index) => {
                    const selected = next.expand_data.random_battle_group.random_groups[index]
                    return row.type !== selected.type || row.group_id !== selected.group_id
                })
            if (wireChanged) {
                const { claims, ...wire } = next
                updates.push(wire)
                if (replacement) replacements.add(next.obj_id)
            }
        }
    }
    if (opened?.fixed.length) {
        birth ??= wildBirthBatch(c)
        if (birth)
            for (const row of opened.fixed) {
                const key = map + ':' + row.id
                if (worldView(state)?.[key]) continue
                const special = birth(row)
                if (special) {
                    putWorld(state, key, special)
                    updates.push(special)
                }
            }
    }
    // Retire effects and leases for the entire replacement set before
    // publishing any scene packets. They are independent across roots.
    retireActorCache(state, retired)
    if (publish && updates.length)
        for (const cmd of [2, 38]) {
            const objects = updates.filter((row) => replacements.has(row.obj_id) === (cmd === 38))
            if (!objects.length) continue
            const value = {
                cmd,
                creator_id: c.id,
                map_id: map,
                player_id: c.id,
                notify_id: c.id,
                map_info: { creator_id: c.id, map_id: map, exist: true, area_id: state.world.area_id, objs: objects },
            }
            if (c.pushWorldObjects) c.pushWorldObjects(value, { before })
            else (before ? c.pushBefore : c.push)('CSProtoWorldMapSync', value)
            // Refresh38 invalidates native nonbattle caches. Re-publish the new
            // generation after that packet, preserving the chosen output stream.
            if (cmd === 38) publishCombatEnemyActivations({ ...c, pushBefore: before ? c.pushBefore : c.push })
        }
    return updates
}
