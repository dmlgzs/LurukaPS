import { matchesWorldPointMarker } from './world-point-catalogue.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { preparedSystemAccess } from './system-access.js'
import { taskStaticRecoveryPoint, tracedStuckPoint } from './task-scenes.js'
import { storyCampaignConfig } from './story-campaign.js'

const positive = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff
const transferKinds = new Map([
    [21, 2],
    [22, 44],
])
// QueryCityBirthPos indexes mainPoint=1 by scene. Keep the existing
// first-row fallback only for scenes without a declared main point.
const sceneBirths = new WeakMap()
export function sceneEntryPoint(tables, mapId) {
    const source = rows(tables, 'world_borthpos')
    let index = sceneBirths.get(source)
    if (!index) {
        index = new Map()
        for (const point of source) {
            if (!index.has(point.cityId) || point.mainPoint === 1) index.set(point.cityId, point)
        }
        sceneBirths.set(source, index)
    }
    return index.get(mapId)
}
// PlayerToOutStuck first looks for a star vein at any distance. If none
// is unlocked, ClosestUnlockPoint uses a strict 200 m radius in 3D.
const recoveryPoints = new WeakMap()
function recoveryCandidates(tables, map) {
    const source = rows(tables, 'world_borthpos')
    let index = recoveryPoints.get(source)
    if (!index) recoveryPoints.set(source, (index = new Map()))
    if (!index.has(map)) {
        const candidates = []
        for (const point of source) {
            if (point.cityId !== map || point.type === 3) continue
            const [x, y, z] = String(point.borthPoint).split('|').map(Number)
            ensure(
                [x, y, z].every(Number.isFinite) && [0, 1].includes(point.lockPoint),
                'Invalid recovery point configuration',
                ErrorCode.GameConfig,
            )
            candidates.push({ point, x, y, z })
        }
        index.set(map, candidates)
    }
    return index.get(map)
}

// PlayerToOutStuck uses this shape for traced, nearest and fallback points.
// A point that was already unlocked can skip currentStuckTransfer entirely.
export function isStuckRequest(request) {
    return request.is_stuck === true && !request.trans_type && !request.client_trans_data && !request.is_keep_playable
}

export function currentStuckTransfer(tables, state, point, request) {
    if (
        !isStuckRequest(request) ||
        state.sharedTeamRun ||
        state.entrust?.run ||
        state.cultTrial ||
        state.abyssRun ||
        state.multiCampaign ||
        point.cityId !== state.world.map_id
    )
        return false
    // PlayerToOutStuck(true) can choose the current traced task. After a
    // scene cut the false variant skips this check, so retain normal recovery.
    if (tracedStuckPoint(tables, state)?.id === point.id) return true
    if (state.storyCampaign || tables.find('world_city', point.cityId)?.type !== 1) return false
    // The latest confirmed controller position is the server's observation
    // of the client's position ledger. No position is accepted from 9132.
    const pos = state.world.pos
    if (!pos || ![pos.x, pos.y, pos.z].every(Number.isSafeInteger)) return false
    const unlocked = new Set(state.world.points)
    let star,
        nearest,
        starDistance = Infinity,
        nearestDistance = 200 ** 2
    for (const row of recoveryCandidates(tables, point.cityId)) {
        if (row.point.lockPoint && !unlocked.has(row.point.id)) continue
        const distance = (pos.x / 100 - row.x) ** 2 + (pos.y / 100 - row.y) ** 2 + (pos.z / 100 - row.z) ** 2
        if (row.point.mainPoint === 2 && distance < starDistance) {
            star = row.point
            starDistance = distance
        }
        if (distance < nearestDistance) {
            nearest = row.point
            nearestDistance = distance
        }
    }
    const selected = star ?? nearest ?? sceneEntryPoint(tables, point.cityId)
    return selected?.id === point.id && (star || nearest || selected.mainPoint === 1) && selected.lockPoint === 0
}

const recoveryScenes = new WeakMap()
function recoverySceneIds(tables, dungeon) {
    let cache = recoveryScenes.get(tables)
    if (!cache) recoveryScenes.set(tables, (cache = new Map()))
    if (!cache.has(dungeon.id)) {
        const config = storyCampaignConfig(tables, dungeon.groupId, dungeon.dungeonGroupOrder)
        ensure(config.dungeon.id === dungeon.id, 'Recovery campaign identity differs', ErrorCode.GameConfig)
        cache.set(dungeon.id, new Set(config.scenes.map(({ scene }) => scene.id)))
    }
    return cache.get(dungeon.id)
}
function rows(tables, name) {
    const value = tables.get(name)
    ensure(Array.isArray(value), 'World point source table is malformed: ' + name, ErrorCode.GameConfig)
    return value
}
// Keep only verified source rows, never a player's transfer permission.
// Unlike Tables.find(), a duplicate ID is an error for these bindings.
const verifiedRows = new WeakMap()
function one(tables, name, id, code = ErrorCode.GameConfig) {
    const source = rows(tables, name)
    let cache = verifiedRows.get(source)
    if (!cache || cache.length !== source.length) {
        cache = { length: source.length, found: new Map() }
        verifiedRows.set(source, cache)
    }
    const hit = cache.found.get(id)
    if (hit && hit.id === id) return hit
    const found = source.filter((row) => row?.id === id)
    ensure(found.length <= 1, 'World point source identity is duplicated: ' + name, ErrorCode.GameConfig)
    ensure(found.length === 1, 'World point source identity is unavailable: ' + name, code)
    cache.found.set(id, found[0])
    return found[0]
}
// Read-only default-point admission for the current same-scene transport.
// It grants no point, reward, discovery, system or GM/map-open permission.
export function currentDefaultTransferPoint(tables, state, point) {
    const map = state.world?.map_id
    ensure(
        positive(map) &&
            positive(point?.id) &&
            positive(point.cityId) &&
            Number.isInteger(point.type) &&
            [0, 1].includes(point.lockPoint),
        'World point source identity is malformed',
        ErrorCode.GameConfig,
    )
    if (point.cityId !== map || point.type !== 2 || point.lockPoint !== 0) return null
    const current = one(tables, 'world_borthpos', point.id, ErrorCode.NotFoundBirthPoint)
    one(tables, 'world_city', map, ErrorCode.NoWorldCityConf)
    ensure(
        current.cityId === point.cityId && current.type === point.type && current.lockPoint === point.lockPoint,
        'World point destination source changed',
        ErrorCode.GameConfig,
    )
    const marks = rows(tables, 'world_filter_mark').filter(
            (mark) => mark?.worldId === map && mark.posId === point.id && [2, 44].includes(mark.markType),
        ),
        candidates = []
    for (const mark of marks) {
        ensure(
            positive(mark.id) && positive(mark.worldmapId),
            'World point map marker is malformed',
            ErrorCode.GameConfig,
        )
        one(tables, 'world_filter_mark', mark.id)
        const object = one(tables, 'worldmap_' + map, mark.worldmapId),
            spawner = one(tables, 'world_spawner', object.spawnerId, ErrorCode.SpawnerConfIsNull)
        if (!transferKinds.has(spawner.objectType)) continue
        ensure(
            transferKinds.get(spawner.objectType) === mark.markType &&
                object.cityId === map &&
                matchesWorldPointMarker(tables, object, mark),
            'World point marker/entity/destination binding differs',
            ErrorCode.GameConfig,
        )
        candidates.push({
            pointId: current.id,
            mapId: map,
            markerId: mark.id,
            objectId: object.id,
            spawnerId: spawner.id,
            objectType: spawner.objectType,
        })
    }
    ensure(candidates.length <= 1, 'Default world point has ambiguous current source bindings', ErrorCode.GameConfig)
    return candidates[0] ?? null
}

// The Lua same-scene request carries the selected point, not the task ID.
export function currentBigMapTransfer(tables, state, point, request) {
    const map = state.world.map_id
    if (
        point.cityId !== map ||
        point.lockPoint !== 0 ||
        state.sharedTeamRun ||
        state.storyCampaign ||
        state.entrust?.run ||
        state.cultTrial ||
        request.is_stuck ||
        request.client_trans_data ||
        request.is_keep_playable ||
        request.trans_type
    )
        return false
    const city = tables.find('world_city', map)
    if (city?.type !== 1) return false
    // TryGetTaskStaticTransferPoint uses the first matching keep list of
    // the selected task, even when its automatic Before action is finished.
    const taskTarget = state.tasks?.some((task) => taskStaticRecoveryPoint(tables, task)?.point.id === point.id)
    if (!taskTarget && (point.mainPoint !== 1 || !['MainCity', 'Meeting'].includes(city.playModule))) return false
    if (
        !rows(tables, 'world_area').some((area) => area.sceneId === map && area.areaMap && area.mapSize) ||
        !preparedSystemAccess(tables, state, 151)
    )
        return false
    if (taskTarget) return true
    // GetNearestNode only uses the main birth when no normal or secondary
    // unlocked marker leads into this scene.
    const main = rows(tables, 'world_borthpos').filter((row) => row.cityId === map && row.mainPoint === 1)
    ensure(main.length === 1 && main[0].id === point.id, 'Map main birth point is ambiguous', ErrorCode.GameConfig)
    for (const marker of rows(tables, 'world_filter_mark')) {
        if (marker.worldId !== map || ![2, 44].includes(marker.markType)) continue
        const destination = tables.find('world_borthpos', marker.posId)
        if (destination?.cityId === map && (!destination.lockPoint || state.world.points.includes(destination.id)))
            return false
    }
    return true
}

// Current GetAllAbbysNode/MapAbbysNode use system1700 and markType201;
// PageBigMap.ExecuteNodeFunction transports to the marker's configured posId.
// This is a read-only entrance admission, not an activated waypoint grant.
export function currentAbyssEntranceTransferPoint(tables, state, point) {
    const map = state.world?.map_id
    if (!point || point.cityId !== map || point.type !== 2 || point.lockPoint !== 0) return null
    const marks = rows(tables, 'world_filter_mark').filter(
        (mark) => mark?.markType === 201 && mark.worldId === map && mark.posId === point.id,
    )
    ensure(marks.length <= 1, 'Abyss entrance point has ambiguous map markers', ErrorCode.GameConfig)
    if (!marks.length) return null
    const mark = marks[0]
    ensure(
        positive(map) && positive(point.id) && positive(mark.id) && positive(mark.worldmapId),
        'Abyss entrance point source is malformed',
        ErrorCode.GameConfig,
    )
    one(tables, 'world_filter_mark', mark.id)
    one(tables, 'world_city', map, ErrorCode.NoWorldCityConf)
    const current = one(tables, 'world_borthpos', point.id, ErrorCode.NotFoundBirthPoint),
        object = one(tables, 'worldmap_' + map, mark.worldmapId)
    ensure(
        current.cityId === map &&
            current.type === point.type &&
            current.lockPoint === point.lockPoint &&
            object.cityId === map &&
            object.filterMark === mark.id,
        'Abyss entrance marker/entity/destination binding differs',
        ErrorCode.GameConfig,
    )
    const access = preparedSystemAccess(tables, state, 1700)
    ensure(access !== undefined, 'Abyss system authority has not been initialized', ErrorCode.GameConfig)
    ensure(access, 'Abyss system is locked', ErrorCode.AbyssSysLock)
    return { pointId: current.id, mapId: map, markerId: mark.id, objectId: object.id }
}

// dungeon_task pairs taskIds with taskTeleportIds by index (current native
// TDDungeonTaskTable.GetTaskTeleportId06023872). These are stage-local points,
// not public waypoints. Admission neither unlocks a point nor witnesses clear.
export function currentCampaignTaskTransferPoint(tables, state, point) {
    const run = state.storyCampaign,
        map = state.world?.map_id
    if (!point || point.cityId !== map || run?.status !== 2 || run.map_id !== map || !run.scenes?.includes(map))
        return null
    const mappings = rows(tables, 'dungeon_task').filter((row) => row.dungeonId === run.dungeon_id)
    ensure(mappings.length <= 1, 'Campaign task point source is duplicated', ErrorCode.GameConfig)
    if (!mappings.length || mappings[0].taskTeleportIds === '') return null
    const ids = String(mappings[0].taskIds).split('|').map(Number),
        points = String(mappings[0].taskTeleportIds).split('|').map(Number)
    ensure(
        ids.length === points.length && ids.length > 0 && ids.every(positive) && points.every(positive),
        'Campaign task point mapping is malformed',
        ErrorCode.GameConfig,
    )
    const active = new Set(
        (state.tasks ?? [])
            .filter((task) => task.nodes?.length && run.task_ids?.includes(task.task_id))
            .map((task) => task.task_id),
    )
    if (!ids.some((id, index) => active.has(id) && points[index] === point.id)) return null
    const dungeon = one(tables, 'dungeon', run.dungeon_id, ErrorCode.DungeonConfNotExist),
        scene = one(tables, 'dungeon_scene', map, ErrorCode.InstanceSceneConfNotExist),
        current = one(tables, 'world_borthpos', point.id, ErrorCode.NotFoundBirthPoint)
    ensure(
        dungeon.groupId === run.group_id &&
            dungeon.dungeonGroupOrder === run.difficulty &&
            scene.mapId === map &&
            current.cityId === map &&
            current.id === point.id,
        'Campaign task point source binding changed',
        ErrorCode.GameConfig,
    )
    return point
}

// FallStepTransportAction sends only point_id. Its useTaskConfigPoint route
// selects the first executing task in dungeon_task order, then that task's
// first matching540020 static source. Do not union future/previous checkpoints.
export function currentCampaignTaskRecoveryPoint(tables, state, point, request = {}) {
    const run = state.storyCampaign,
        map = state.world?.map_id
    if (
        !point ||
        state.sharedTeamRun ||
        run?.status !== 2 ||
        run.map_id !== map ||
        !run.task_ids?.length ||
        request.is_stuck === true ||
        (request.client_trans_data ?? 0) !== 0 ||
        (request.is_keep_playable ?? false) !== false
    )
        return null
    const mappings = rows(tables, 'dungeon_task').filter((row) => row.dungeonId === run.dungeon_id)
    ensure(mappings.length <= 1, 'Recovery task mapping is duplicated', ErrorCode.GameConfig)
    if (!mappings.length) return null
    const ids = String(mappings[0].taskIds).split('|').map(Number)
    ensure(ids.length > 0 && ids.every(positive), 'Recovery task list is malformed', ErrorCode.GameConfig)
    const active = new Map(
            (state.tasks ?? [])
                .filter((task) => task.nodes?.length && run.task_ids.includes(task.task_id))
                .map((task) => [task.task_id, task]),
        ),
        task = ids.map((id) => active.get(id)).find(Boolean),
        recovery = task && taskStaticRecoveryPoint(tables, task)
    if (!recovery || recovery.point.id !== point.id) return null
    const dungeon = one(tables, 'dungeon', run.dungeon_id, ErrorCode.DungeonConfNotExist),
        scenes = recoverySceneIds(tables, dungeon),
        from = one(tables, 'dungeon_scene', map, ErrorCode.InstanceSceneConfNotExist),
        to = one(tables, 'dungeon_scene', point.cityId, ErrorCode.InstanceSceneConfNotExist),
        current = one(tables, 'world_borthpos', point.id, ErrorCode.NotFoundBirthPoint)
    ensure(
        dungeon.groupId === run.group_id &&
            dungeon.dungeonGroupOrder === run.difficulty &&
            scenes.has(map) &&
            scenes.has(point.cityId) &&
            from.mapId === map &&
            to.mapId === point.cityId &&
            current.cityId === point.cityId,
        'Recovery task scene binding differs',
        ErrorCode.GameConfig,
    )
    return { task_id: task.task_id, node_id: recovery.node_id, point_id: current.id, map_id: current.cityId }
}
