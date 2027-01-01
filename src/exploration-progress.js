import { markAchievementSource, readDraftField, recordRowEdit } from './dirty-rows.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { earnedWorldMapUnlock } from './world-map-unlocks.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const catalogs = new WeakMap()
// Event selectors locate the object. TDExplore.regionid owns the XP.
export function matchesExplorationRegion(tables, goal, scene) {
    if (goal.regionid === scene) return true
    return tables
        .get('area')
        .some(
            (area) =>
                area.sceneId === scene &&
                area.worldAreaId === goal.areaid &&
                area.mainSceneId === goal.regionid &&
                goal.regionid > 0,
        )
}
function catalog(tables) {
    if (!catalogs.has(tables)) {
        const missions = new Map(),
            mapUnlocks = [],
            curves = new Map()
        for (const row of tables.get('explore')) {
            valid(
                uint(row.id) &&
                    row.id > 0 &&
                    !missions.has(row.id) &&
                    uint(row.regionid) &&
                    row.regionid > 0 &&
                    uint(row.exploreexp),
                'Invalid exploration mission definition',
            )
            missions.set(row.id, row)
            if (String(row.condition).startsWith('2554|')) {
                const [, scene, expected, ...extra] = row.condition.split('|').map(Number)
                valid(
                    uint(scene) &&
                        scene > 0 &&
                        expected === 1 &&
                        !extra.length &&
                        tables.find('common_condition', 2554)?.name === 'WorldMapUnlock' &&
                        matchesExplorationRegion(tables, row, scene),
                    'Invalid map unlock exploration condition',
                )
                mapUnlocks.push({ id: row.id, scene })
            }
        }
        for (const row of tables.get('explore_map_reward')) {
            if (!curves.has(row.mapId)) curves.set(row.mapId, [])
            curves.get(row.mapId).push(row)
        }
        for (const curve of curves.values()) {
            curve.sort((a, b) => a.exploreLevel - b.exploreLevel)
            valid(
                curve.every((row, i) => row.exploreLevel === i + 1 && uint(row.levelUpExp) && row.levelUpExp > 0),
                'Invalid current exploration level curve',
            )
        }
        catalogs.set(tables, { missions, curves, mapUnlocks })
    }
    return catalogs.get(tables)
}

// Several producers observe the same mission list on entry. Cache only
// positions from fully immutable rows; a mutable draft must be revalidated.
const missionIndexes = new WeakMap()
function missionIndex(rows) {
    const known = missionIndexes.get(rows)
    if (known) return known
    const index = new Map()
    let immutable = Object.isFrozen(rows)
    for (const row of rows) {
        valid(
            uint(row.exploration_id) &&
                row.exploration_id > 0 &&
                !index.has(row.exploration_id) &&
                uint(row.num ?? 0) &&
                typeof (row.complete ?? false) === 'boolean',
            'Invalid saved exploration mission',
        )
        index.set(row.exploration_id, index.size)
        immutable &&= Object.isFrozen(row)
    }
    if (immutable) missionIndexes.set(rows, index)
    return index
}

// Qualified producers supply facts, never experience amounts. Native one-off
// and type7 count-based rows have different credit/terminal semantics.
function applyExplorationProgress(tables, state, now, completed, cumulative, onUnbound) {
    valid(uint(now) && Array.isArray(completed), 'Invalid exploration completion input')
    const source = catalog(tables),
        previous = readDraftField(state, 'exploration') ?? { map_info: [], mission_info: [] }
    valid(Array.isArray(previous.map_info) && Array.isArray(previous.mission_info), 'Invalid exploration lists')
    // Index positions, not borrowed records. Login can observe several
    // unchanged families in succession without opening a writable draft.
    let exploration
    const maps = new Map(),
        missions = missionIndex(previous.mission_info),
        changedMaps = new Map(),
        changedMissions = [],
        observed = new Set()
    for (const row of previous.map_info) {
        valid(
            uint(row.map_id) &&
                row.map_id > 0 &&
                !maps.has(row.map_id) &&
                uint(row.lv) &&
                uint(row.exp) &&
                Array.isArray(row.rewards ?? []) &&
                (row.rewards ?? []).every(uint),
            'Invalid saved exploration map',
        )
        maps.set(row.map_id, maps.size)
    }
    for (const { id, num, total } of completed) {
        const goal = source.missions.get(id)
        const summary = goal?.exploreType === 7 && goal?.filler === 101
        valid(!!summary === !!cumulative, 'Exploration producer uses the wrong native count semantics')
        valid(
            goal && uint(num) && (cumulative ? uint(total) && total > 0 : num > 0) && !observed.has(id),
            'Invalid exploration completion fact',
        )
        observed.add(id)
        const index = missions.get(id),
            old = index === undefined ? undefined : previous.mission_info[index],
            previousNum = old?.num ?? 0,
            nextNum = cumulative ? Math.max(previousNum, num) : num,
            complete = cumulative ? nextNum >= total : true
        if (previousNum > num) onUnbound?.(id)
        // MapExplorationProgressUtil counts a one-off row with positive NUM
        // even if its complete flag is false (notably 9125 transfer points).
        // Photo goals use the table count instead of the one-off predicate.
        if (
            cumulative
                ? (!old && nextNum === 0) || (old?.num === nextNum && old?.complete === complete)
                : old?.complete || (goal.exploreType === 4 ? previousNum >= num : previousNum > 0)
        )
            continue
        const curve = source.curves.get(goal.regionid)
        valid(curve?.length, 'Exploration map curve is unavailable')
        if (!exploration) {
            if (missionIndexes.has(previous.mission_info)) {
                const { mission_info, ...header } = previous
                exploration = { ...structuredClone(header), mission_info: mission_info.slice() }
            } else exploration = structuredClone(previous)
        }
        const mapIndex = maps.get(goal.regionid)
        let map = mapIndex === undefined ? undefined : exploration.map_info[mapIndex]
        if (!map) {
            map = { map_id: goal.regionid, lv: 0, exp: 0, time: now, rewards: [] }
            maps.set(goal.regionid, exploration.map_info.length)
            exploration.map_info.push(map)
        }
        const delta = goal.exploreexp * (cumulative ? nextNum - previousNum : 1)
        valid(uint(delta) && map.lv <= curve.length && uint(map.exp + delta), 'Invalid exploration experience range')
        map.exp += delta
        while (map.lv < curve.length && map.exp >= curve[map.lv].levelUpExp) {
            map.exp -= curve[map.lv].levelUpExp
            map.lv++
        }
        map.time = now
        // Duplicate facts are rejected above, so a new mission cannot be
        // referenced again by this batch.
        const slot = index ?? exploration.mission_info.length
        const mission = { ...exploration.mission_info[slot], exploration_id: id, num: nextNum, complete }
        exploration.mission_info[slot] = mission
        if (missionIndexes.has(previous.mission_info))
            recordRowEdit(previous.mission_info, exploration.mission_info, slot)
        changedMissions.push(mission)
        changedMaps.set(goal.regionid, map)
    }
    if (!changedMissions.length) return null
    markAchievementSource(state, 'pet-area')
    markAchievementSource(state, 'state-counter')
    state.exploration = exploration
    return { map_info: [...changedMaps.values()], mission_info: changedMissions, login: false }
}

export function completeExplorationMissions(tables, state, now, completed) {
    return applyExplorationProgress(tables, state, now, completed, false)
}

export function observeMapUnlockExploration(tables, state, now) {
    const { mapUnlocks } = catalog(tables)
    if (!mapUnlocks.length) return null
    const rows = readDraftField(state, 'exploration')?.mission_info ?? []
    const index = missionIndex(rows)
    const completed = []
    for (const { id, scene } of mapUnlocks) {
        const saved = rows[index.get(id)]
        if (saved?.complete || saved?.num > 0) continue
        if (earnedWorldMapUnlock(tables, state, scene)) completed.push({ id, num: 1 })
    }
    return completed.length ? completeExplorationMissions(tables, state, now, completed) : null
}

// Type7/filler101 UI multiplies the accumulated NUM by exploreexp. Its
// completed flag must not freeze further distinct-object progress.
export function updateExplorationCounts(tables, state, now, counts, onUnbound) {
    return applyExplorationProgress(tables, state, now, counts, true, onUnbound)
}
