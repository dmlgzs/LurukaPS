import { ErrorCode } from './error-codes.js'
import { homeBuildingGroup } from './home-building-availability.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { ownedResourceCount } from './item-acquisition.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
export function gridPosition(anchor) {
    ensure(Number.isInteger(anchor) && anchor >= 0 && anchor <= 0xffffffff, 'Invalid home anchor')
    const x = anchor >>> 16,
        y = anchor & 65535
    return { x: (x >>> 1) ^ -(x & 1), y: (y >>> 1) ^ -(y & 1) }
}
export function gridAnchor(x, y) {
    ensure(
        [x, y].every((n) => Number.isInteger(n) && n >= -32768 && n <= 32767),
        'Home coordinate outside signed 16-bit range',
    )
    return ((((x << 1) ^ (x >> 31)) << 16) | (((y << 1) ^ (y >> 31)) & 65535)) >>> 0
}
export function homeCondition(text, state) {
    if (!text) return true
    const terms = String(text).includes('#')
        ? String(text)
              .split('|')
              .map((s) => s.split('#').map(Number))
        : [String(text).split('|').map(Number)]
    return terms.every(([id, n, level, count]) => {
        if (id === 2004) return readDraftField(state.player, 'basic_info').lv >= n
        if (id === 12045) return taskNodeFinishedCurrentAttempt(state, n, level)
        if (id === 11009) return (state.home?.stage || 1) >= n
        // Current CheckHomeLevel(15017) reads HomeLevelNewBase.level;
        // 11009 is the separate legacy home stage condition.
        if (id === 15017) return Number.isSafeInteger(state.home?.level) && state.home.level >= n
        if (id === 11012) return (state.home?.technology?.levels[n]?.level || 0) >= (level || 1)
        // A recipe is known while its formula item is in the bag.
        if (id === 12081) return ownedResourceCount(state, n, level) >= count
        if (id === 61001) return (state.reputations?.[n]?.level ?? 0) >= level
        return false
    })
}
const buildingLimitGroups = new WeakMap()
// HomeUtil.GetBuildingCount adds successive rows up to the first locked one.
// Only cache the table order. Eligibility changes with the player's home.
export function buildingGroupLimit(tables, state, groupId) {
    let groups = buildingLimitGroups.get(tables)
    if (!groups) {
        groups = new Map()
        for (const row of tables.get('home_building_num').toSorted((a, b) => a.id - b.id)) {
            if (!groups.has(row.groupId)) groups.set(row.groupId, [])
            groups.get(row.groupId).push(row)
        }
        buildingLimitGroups.set(tables, groups)
    }
    let limit = 0
    for (const row of groups.get(groupId) ?? []) {
        if (!homeCondition(row.unlockCondition, state)) break
        ensure(Number.isSafeInteger(row.addNum) && row.addNum >= 0, 'Invalid building limit', ErrorCode.GameConfig)
        limit += row.addNum
    }
    return limit
}
export function buildingRect(tables, buildId, locate) {
    const config = tables.find('home_building', buildId),
        object = config && tables.find('home_object', config.objId)
    ensure(object, 'Missing building footprint', ErrorCode.BuildConfNotFound)
    let size = String(object.homeItemSize).split('|').map(Number)
    ensure(
        size.length === 2 && size.every((n) => Number.isInteger(n) && n > 0),
        'Invalid building footprint',
        ErrorCode.GameConfig,
    )
    const direction = locate?.direction ?? 0
    ensure(Number.isInteger(direction) && direction >= 0 && direction <= 3, 'Invalid home rotation')
    if (direction & 1) size.reverse()
    const pos = gridPosition(locate.anchor)
    return { x: pos.x, y: pos.y, w: size[0], h: size[1] }
}
// 1.1 lists the areas of each building. Without the column all are outdoors.
export const buildableOutdoors = (config) => !config?.place || String(config.place).split('|').includes('1')
// LOCAL: an area already over the limit keeps its buildings and may move them.
function requireBuildAreaLoad(tables, state, buildId) {
    const limit = Number(tables.get('game').find((row) => row.title === 'HOME_BUILDING_LOAD_COST')?.value)
    if (!limit) return
    const cost = (id) => tables.find('home_object', tables.find('home_building', id)?.objId)?.loadCost ?? 0
    const load = state.home.builds.reduce((sum, build) => sum + cost(build.build_id), cost(buildId))
    ensure(load <= limit, 'Building area load limit reached', ErrorCode.HomeBuildLoadLimit)
}
export function validatePlacement(tables, state, buildId, locate, ignoreGuid = 0, { checkLimit = true } = {}) {
    ensure(locate, 'Missing building placement')
    for (const field of ['position', 'rotation', 'scale', 'center'])
        if (locate[field])
            ensure(
                ['x', 'y', 'z'].every(
                    (axis) => locate[field][axis] === undefined || Number.isFinite(locate[field][axis]),
                ),
                'Invalid building transform',
            )
    const block = tables.find('home_block', locate.block_id)
    ensure(block, 'Unknown home block')
    ensure(
        block.blockType === 0 && [1, 2].includes(block.groupType),
        'Not a building placement block',
        ErrorCode.InvalidProtoID,
    )
    ensure(homeCondition(block.unlockCondi, state), 'Home block is locked')
    const start = String(block.blockStartPos).split('|').map(Number),
        end = String(block.blockEndPos).split('|').map(Number)
    ensure(
        start.length === 2 && end.length === 2 && [...start, ...end].every(Number.isFinite),
        'Missing home block bounds',
        ErrorCode.GameConfig,
    )
    ensure(
        buildableOutdoors(tables.find('home_building', buildId)),
        'Furniture belongs in the main house',
        ErrorCode.HomeBuildCannotLocate,
    )
    const rect = buildingRect(tables, buildId, locate)
    ensure(
        rect.x >= Math.min(start[0], end[0]) &&
            rect.y >= Math.min(start[1], end[1]) &&
            rect.x + rect.w <= Math.max(start[0], end[0]) &&
            rect.y + rect.h <= Math.max(start[1], end[1]),
        'Building lies outside home block',
    )
    for (const other of state.home.builds) {
        if (other.guid === ignoreGuid || other.locate.block_id !== locate.block_id) continue
        const r = buildingRect(tables, other.build_id, other.locate)
        ensure(
            !(rect.x < r.x + r.w && rect.x + rect.w > r.x && rect.y < r.y + r.h && rect.y + rect.h > r.y),
            'Building overlaps another building',
        )
    }
    const config = tables.find('home_building', buildId),
        group = homeBuildingGroup(tables, config.groupId)
    ensure(group, 'Missing building group', ErrorCode.BuildGroupConfNotFound)
    ensure(homeCondition(group.unlockCondi, state), 'Building group is locked')
    // Existing owned fields can be upgraded into a type with no newly
    // constructible slots. Moving those instances does not allocate a slot.
    if (!checkLimit) return group
    const limit = buildingGroupLimit(tables, state, group.groupId)
    const used = state.home.builds.filter(
        (b) => b.guid !== ignoreGuid && tables.find('home_building', b.build_id)?.groupId === group.groupId,
    ).length
    ensure(used < limit, 'Building group limit reached', ErrorCode.HomeBuildLocateNumMax)
    if (!ignoreGuid) requireBuildAreaLoad(tables, state, buildId)
    return group
}
