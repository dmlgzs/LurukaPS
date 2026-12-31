import { randomInt as defaultRandom } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeCompleted } from './tasks.js'
import { worldView, putWorld } from './world-object-draft.js'
import { deleteWorldObjectAoi } from './world-object-aoi.js'

const catalogs = new WeakMap()
const day = 86400
const zone = 8 * 3600
const claimKey = 'weekly_rare_kibo'
const unlockTask = 106002
const unlockNode = 64

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

function dailyHour(tables) {
    const value = Number(tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME')?.value)
    ensure(
        Number.isInteger(value) && value >= 0 && value < 24,
        'Daily refresh hour is unavailable',
        ErrorCode.GameConfig,
    )
    return value
}
export function worldGameDayStart(tables, now) {
    ensure(Number.isFinite(now) && now >= 0, 'Weekly rare kibo clock is invalid', ErrorCode.GameConfig)
    const offset = zone - dailyHour(tables) * 3600
    return Math.floor((now + offset) / day) * day - offset
}
export function worldGameWeekday(tables, now) {
    const start = worldGameDayStart(tables, now)
    const weekday = new Date((start + zone) * 1000).getUTCDay()
    return weekday === 0 ? 7 : weekday
}
export function weeklyRareRebirth(spawner) {
    const raw = String(spawner?.spawnerReborn ?? '').trim()
    if (!raw) return null
    const parts = raw.split('|')
    if (parts[0] !== '5' || parts.length < 2) return null
    const weekdays = parts.slice(1).map(Number)
    ensure(
        weekdays.every((value) => Number.isInteger(value) && value >= 1 && value <= 7) &&
            new Set(weekdays).size === weekdays.length,
        'Weekly rare kibo rebirth weekdays are malformed',
        ErrorCode.GameConfig,
    )
    return { type: 5, weekdays }
}
export function weeklyRareNeedsSavedPos(row, spawner) {
    return pathId(row, spawner ?? {}) > 0
}
function pathId(row, spawner) {
    const text = `${row?.expandParams ?? ''}|${spawner?.expandParams ?? ''}`
    const match = /(?:^|\|)specialRandomBornPos#([1-9]\d*)(?:\||$)/.exec(text)
    return match ? Number(match[1]) : 0
}
function pathPoints(tables, id, sceneId) {
    const row = tables.find('world_path_node', id)
    ensure(
        row && row.sceneId === sceneId && typeof row.pathNode === 'string' && row.pathNode,
        'Weekly rare kibo path is unavailable',
        ErrorCode.GameConfig,
    )
    const points = row.pathNode.split('|').map((part) => {
        const [x, y, z, ...extra] = part.split('#').map(Number)
        ensure(
            !extra.length && [x, y, z].every(Number.isFinite),
            'Weekly rare kibo path point is malformed',
            ErrorCode.GameConfig,
        )
        return { x: Math.round(x * 100), y: Math.round(y * 100), z: Math.round(z * 100) }
    })
    ensure(points.length > 0 && points.length <= 64, 'Weekly rare kibo path is empty', ErrorCode.GameConfig)
    return points
}
function catalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    const maps = new Map()
    for (const city of tables.get('world_city')) {
        if (city.type !== 1) continue
        const name = 'worldmap_' + city.id
        let rows
        try {
            rows = tables.get(name)
        } catch {
            continue
        }
        if (!Array.isArray(rows)) continue
        const rares = []
        for (const row of rows) {
            const spawner = tables.find('world_spawner', row.spawnerId)
            const rule = weeklyRareRebirth(spawner)
            const path = pathId(row, spawner ?? {})
            if (!rule || !path) continue
            ensure(
                spawner.objectType === 50 && row.cityId === city.id && row.initStatus === 0 && row.isstory === 0,
                'Weekly rare kibo source is malformed',
                ErrorCode.GameConfig,
            )
            const group = tables.find('world_enemy_group', row.expandId)
            const packIds = String(group?.enemyList ?? '')
                .split('|')
                .map(Number)
            ensure(
                packIds.length === 1 && packIds[0] > 0 && tables.find('enemy_pack', packIds[0]),
                'Weekly rare kibo requires a single configured enemy',
                ErrorCode.GameConfig,
            )
            const root = ((3n << 56n) | BigInt(row.id)).toString()
            rares.push({
                root,
                members: [root],
                packIds,
                groupId: row.expandId,
                map: city.id,
                row,
                spawner,
                rule,
                path,
                points: pathPoints(tables, path, city.id),
            })
        }
        if (rares.length) maps.set(city.id, rares)
    }
    catalogs.set(tables, maps)
    return maps
}
export function weeklyRareKiboRows(tables, map) {
    return catalog(tables).get(map) ?? []
}
export function currentWeeklyRareCycle(tables, now, weekdays) {
    let start = worldGameDayStart(tables, now)
    for (let i = 0; i < 7; i++) {
        if (weekdays.includes(worldGameWeekday(tables, start))) return start
        start -= day
    }
    ensure(false, 'Weekly rare kibo refresh cycle is unavailable', ErrorCode.GameConfig)
}
function unlocked(state) {
    return taskNodeCompleted(state, unlockTask, unlockNode)
}
function claimOf(record) {
    const claim = record?.claims?.[claimKey]
    return claim && claim.version === 1 && uint(claim.cycle) ? claim : null
}
function hiddenRecord(row, previous, now, cycle, retired) {
    return {
        ...previous,
        obj_id: row.id,
        active: false,
        complete: false,
        time: now,
        next_time: 0,
        claims: {
            ...previous?.claims,
            [claimKey]: { version: 1, cycle, retired: !!retired, point: claimOf(previous)?.point ?? null },
        },
    }
}
function liveRecord(row, previous, now, cycle, point, pos) {
    const { battle_group, ...expand } = previous?.expand_data ?? {}
    return {
        ...previous,
        obj_id: row.id,
        active: true,
        complete: false,
        time: now,
        next_time: 0,
        pos: { ...pos },
        state_data: { step: 0, complete: false, children: [] },
        expand_data: expand,
        claims: {
            ...previous?.claims,
            [claimKey]: { version: 1, cycle, retired: false, point },
        },
    }
}
function retireRuntime(c, objectId) {
    if (c.state.combat?.map_id !== c.state.world.map_id) return
    const guid = ((3n << 56n) | BigInt(objectId)).toString()
    deleteWorldObjectAoi(c, { u64s: [guid] })
    const battle = c.state.combat
    if (battle.entities?.[guid]) {
        const { [guid]: _, ...entities } = battle.entities
        battle.entities = entities
    }
    if (battle.enemyActivations?.[guid]) {
        const { [guid]: _, ...activations } = battle.enemyActivations
        battle.enemyActivations = activations
    }
}
export function prepareWeeklyRareKibo(c) {
    const { tables, state, now } = c
    const map = state.world?.map_id
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return false
    const rows = weeklyRareKiboRows(tables, map)
    if (!rows.length) return false
    const roll = c.randomInt ?? defaultRandom
    let changed = false
    for (const rare of rows) {
        const key = map + ':' + rare.row.id
        const previous = worldView(state)?.[key]
        const cycle = currentWeeklyRareCycle(tables, now, rare.rule.weekdays)
        const claim = claimOf(previous)
        if (!unlocked(state)) {
            if (previous?.active !== false || claim?.cycle !== cycle || claim?.retired) {
                putWorld(state, key, hiddenRecord(rare.row, previous, now, cycle, false))
                changed = true
            }
            continue
        }
        if (claim?.cycle === cycle && claim.retired) {
            if (previous?.active !== false) {
                putWorld(state, key, hiddenRecord(rare.row, previous, now, cycle, true))
                changed = true
            }
            continue
        }
        if (claim?.cycle === cycle && previous?.active !== false && previous?.pos) continue
        const point = roll(rare.points.length)
        ensure(
            Number.isInteger(point) && point >= 0 && point < rare.points.length,
            'Weekly rare kibo point roll is invalid',
            ErrorCode.GameConfig,
        )
        if (previous && previous.active !== false) retireRuntime(c, rare.row.id)
        putWorld(state, key, liveRecord(rare.row, previous, now, cycle, point, rare.points[point]))
        changed = true
    }
    return changed
}
export function weeklyRareSource(tables, map, objectId) {
    return weeklyRareKiboRows(tables, map).find((rare) => rare.row.id === objectId)
}

export function recordWeeklyRareRetirement(tables, state, entity, now, finishes) {
    if (
        !entity ||
        entity.hp !== 0 ||
        entity.alive_state !== 1 ||
        entity.npc_duel ||
        state.sharedTeamRun ||
        !/^[1-9]\d*$/.test(String(entity.uuid)) ||
        BigInt(entity.uuid) >> 56n !== 3n ||
        state.combat?.map_id !== state.world.map_id
    )
        return false
    const objectId = Number(BigInt(entity.uuid) & 0xffffffffn)
    const rare = weeklyRareSource(tables, state.world.map_id, objectId)
    if (!rare || String(entity.uuid) !== rare.root || (entity.pack_id && entity.pack_id !== rare.packIds[0]))
        return false
    const key = state.world.map_id + ':' + objectId
    const previous = worldView(state)?.[key]
    const cycle = currentWeeklyRareCycle(tables, now, rare.rule.weekdays)
    const claim = claimOf(previous)
    if (previous?.active === false) return false
    finishes?.set(rare.root, { source: rare, id: rare.root })
    putWorld(state, key, hiddenRecord(rare.row, previous, now, claim?.cycle ?? cycle, true))
    return true
}
