import { currentCaptureResult } from '../pet-capture-scope.js'
import { isEnemySlotPlaceholder, trackingDeathBlocks } from '../pet-tracking-scope.js'
import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { worldSearchVisible as visible } from '../world-search-visible.js'
import { findUncompletedWorldObject } from '../world-detectors.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { isActiveDynamicEgg } from '../world-object-aoi.js'
import { configuredEnemyGroupAppearance, enemyBasePetId } from '../world-enemy-appearance.js'
import { combatEntityView } from '../combat-enemy-lifecycle.js'
import { worldView } from '../world-object-draft.js'
import { weeklyRareNeedsSavedPos } from '../world-weekly-rare-kibo.js'
import { readDraftField } from '../dirty-rows.js'

const positionValid = (pos) => pos && ['x', 'y', 'z'].every((axis) => Number.isFinite(pos[axis]))
const distanceSquared = (a, b) => ['x', 'y', 'z'].reduce((n, axis) => n + (a[axis] - b[axis]) ** 2, 0)
function configuredPosition(value) {
    const [x, y, z] = String(value)
        .split('|')
        .map((n) => Math.round(Number(n) * 100))
    return { x, y, z }
}
function specialPet(tables, state, record, row, spawner) {
    const group =
        spawner.objectType === 50
            ? record?.expand_data?.battle_group
            : spawner.objectType === 51
              ? record?.expand_data?.random_battle_group
              : null
    const fixed = spawner.objectType === 50 ? configuredEnemyGroupAppearance(tables, row.expandId) : null,
        appearance =
            fixed ??
            (group?.special_type > 0
                ? {
                      special: group.special_type,
                      index: group.special_index ?? 0,
                      color: group.color ?? 0,
                  }
                : null)
    if (!appearance || ![1, 2, 3, 4, 5].includes(appearance.special)) return null
    const slot = appearance.index
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= 256) return null
    if (group?.world_indexes && !group.world_indexes.includes(slot)) return null
    if (!group && !(fixed?.displayCount > slot)) return null
    // Official 9103/38 can publish a visible slot with an empty FObjInfo.
    // Its zero HP has no identity. A real member or a live terminal still wins.
    const entry = group?.monsters?.find((item, index) => (item.obj_key?.obj_index ?? index) === slot)
    const monster = isEnemySlotPlaceholder(entry) ? undefined : entry
    if (!monster && !fixed && !group?.world_indexes?.includes(slot)) return null
    const uid = monster?.uid ?? ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString()
    if (!uid || currentCaptureResult(state, uid)) return null
    const battle = readDraftField(state, 'combat'),
        runtime = battle?.map_id === state.world.map_id ? combatEntityView(battle, uid) : null
    if (
        runtime?.captured ||
        (runtime?.hp ?? monster?.hp) === 0 ||
        (runtime?.alive_state ?? monster?.alive_state ?? 0) !== 0
    )
        return null
    let packId = monster?.enemy_pack ?? fixed?.packId
    if (!monster && !fixed) {
        const groupId = spawner.objectType === 50 ? row.expandId : group.record_group_id
        const roster = tables.find('world_enemy_group', groupId)?.enemyList
        packId = Number(roster?.split('|')[slot])
        if (!packId) return null
    }
    if (trackingDeathBlocks(state, state.world.map_id, uid, packId)) return null
    const pack = tables.find('enemy_pack', packId),
        enemy = tables.find('enemy', pack?.enemyId ?? monster?.id ?? fixed?.enemyId),
        petId = enemyBasePetId(tables, enemy)
    if (!petId || !tables.find('pet', petId)) return null
    const pos =
        runtime?.pos ??
        monster?.move?.pos ??
        record?.pos ??
        (weeklyRareNeedsSavedPos(row, spawner) ? null : configuredPosition(row.position))
    if (!pos) return null
    return {
        obj_id: row.id,
        pos,
        search_type: 2,
        special_type: appearance.special,
        pet_id: petId,
        color: appearance.color,
    }
}
// Index candidate keys only. World drafts replace the published header on
// any edit. Live HP, visibility, ownership and range still change between reads.
const candidatesByWorld = new WeakMap()
function searchKeys(records, map) {
    const cached = candidatesByWorld.get(records)
    if (cached?.map === map) return cached.keys
    const keys = [],
        prefix = map + ':'
    for (const key in records) {
        if (!key.startsWith(prefix)) continue
        const row = records[key],
            expand = row?.expand_data
        // Keep mutable children of a shallow-frozen map in the live scan.
        if (
            expand?.dynamic_obj ||
            expand?.battle_group?.special_type ||
            expand?.random_battle_group?.special_type ||
            !Object.isFrozen(row) ||
            !Object.isFrozen(expand) ||
            !Object.isFrozen(expand?.battle_group) ||
            !Object.isFrozen(expand?.random_battle_group)
        )
            keys.push(key)
    }
    if (Object.isFrozen(records)) candidatesByWorld.set(records, { map, keys })
    return keys
}

export function registerWorldSearch(on, tables) {
    on('FindUnCompletedWorldObj', findUncompletedWorldObject)
    const catalog = new WorldObjectCatalog(tables),
        eggs = new Map(),
        fixedRows = new Map()
    function configuredSpecialRows(map, name) {
        if (!fixedRows.has(map)) {
            fixedRows.set(
                map,
                catalog
                    .get(name)
                    .filter(
                        (row) =>
                            catalog.find('world_spawner', row.spawnerId)?.objectType === 50 &&
                            configuredEnemyGroupAppearance(tables, row.expandId),
                    ),
            )
        }
        return fixedRows.get(map)
    }
    const maxRange = Number(tables.get('game').find((row) => row.title === 'SKILL_SEARCHSKILL_MAX_RANGE')?.value)
    ensure(Number.isFinite(maxRange) && maxRange > 0, 'Search range configuration unavailable', ErrorCode.GameConfig)
    on('WorldObjSearch', ({ state }, request) => {
        const type = request.search_type,
            filter = request.attribute_filter ?? 0,
            count = request.search_count ?? 0,
            range = request.search_range ?? 0
        ensure([1, 2, 3].includes(type), 'Unknown world object search type')
        ensure(
            [filter, count, range].every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff),
            'Invalid world object search parameters',
        )
        // Current MapStore.BuildBattleExploreSearchReq sets only type,
        // optional count and ceil(metres). Nonzero attribute_filter still has
        // no proven caller/semantics; do not guess an elemental bitmask.
        ensure(filter === 0, 'World search attribute filter is not implemented', ErrorCode.FunctionClosed)
        ensure(positionValid(state.world.pos), 'Search position unavailable', ErrorCode.InvalidTarget)
        // A zero count is used by the client's overload. The local response bound
        // is 64; the 100m range comes from game.json, not a guessed skill radius.
        const limit = Math.min(count || 64, 64),
            radiusSquared = (Math.min(range || maxRange, maxRange) * 100) ** 2,
            map = state.world.map_id,
            results = new Map()
        const add = (value) => {
            if (!positionValid(value.pos)) return
            const distance = distanceSquared(state.world.pos, value.pos)
            if (distance <= radiusSquared)
                results.set(value.obj_id, { value: { ...value, pos: { ...value.pos } }, distance })
        }
        const records = worldView(state) ?? {},
            name = catalog.staticMapName(map)
        if (type !== 2 && name) {
            if (!eggs.has(map)) {
                eggs.set(
                    map,
                    catalog.get(name).filter((row) => catalog.find('world_spawner', row.spawnerId)?.objectType === 31),
                )
            }
            for (const row of eggs.get(map)) {
                const record = records[map + ':' + row.id]
                if (visible(row, record, state, { tables }))
                    add({ obj_id: row.id, pos: record?.pos ?? catalog.object(map, row.id).pos, search_type: 1 })
            }
        }
        const candidates =
            type === 1 || !name
                ? null
                : new Map(
                      configuredSpecialRows(map, name).map((row) => [
                          row.id,
                          { row, record: records[map + ':' + row.id] },
                      ]),
                  )
        // A 9103 dynamic egg has no worldmap row. Search the same live object
        // that 9133 can pick up without rolling an egg or opening a world draft.
        const dynamicEggs = type !== 2 && !state.sharedTeamRun
        for (const key of searchKeys(records, map)) {
            const record = records[key],
                expand = record?.expand_data
            if (!expand) continue
            if (dynamicEggs && isActiveDynamicEgg(tables, map, key, record))
                add({ obj_id: record.obj_id, pos: record.pos, search_type: 1 })
            if (candidates && (expand.battle_group?.special_type || expand.random_battle_group?.special_type)) {
                const row = catalog.find(name, record.obj_id)
                if (row) candidates.set(row.id, { row, record })
            }
        }
        if (candidates) {
            for (const { row, record } of candidates.values()) {
                if (!visible(row, record, state, { tables })) continue
                const dynamicSpawner = record?.expand_data?.dynamic_obj?.spawner_id
                const spawner = catalog.find('world_spawner', dynamicSpawner || row.spawnerId)
                const result = spawner && specialPet(tables, state, record, row, spawner)
                if (result) add(result)
            }
        }
        return {
            search_type: type,
            results: [...results.values()]
                .sort((a, b) => a.distance - b.distance || a.value.obj_id - b.value.obj_id)
                .slice(0, limit)
                .map((entry) => entry.value),
        }
    })
}
