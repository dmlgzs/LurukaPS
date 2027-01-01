import { randomInt as defaultRandom } from 'node:crypto'
import policy from '../configs/world-weekly-rare-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeCompleted } from './tasks.js'
import { worldView, putWorld } from './world-object-draft.js'
import { nextWorldDailyBoundary } from './world-daily-collections.js'
import { activateFixedWorldLife, retireWorldEnemyLife, publishWorldRebirth } from './world-enemy-respawn.js'
import { readDraftField } from './dirty-rows.js'
import { tableExportManifest } from './table-source.js'

const catalogs = new WeakMap()
const day = 86400
const zone = 8 * 3600
const claimKey = 'weekly_rare_kibo'
// LOCAL: the current beginner guide describes this encounter and carries
// its task gate. Cache the parsed reference, never a player's completion.
const guideGates = new WeakMap()

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

export function worldGameDayStart(tables, now) {
    ensure(Number.isFinite(now) && now >= 0, 'Weekly rare kibo clock is invalid', ErrorCode.GameConfig)
    const next = nextWorldDailyBoundary(tables, now)
    ensure(next !== null, 'Daily refresh hour is unavailable', ErrorCode.GameConfig)
    return next - day
}
function weekday(start) {
    // Unix day zero is Thursday. The game day starts after local midnight.
    return ((Math.floor((start + zone) / day) + 3) % 7) + 1
}
export function worldGameWeekday(tables, now) {
    return weekday(worldGameDayStart(tables, now))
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
// Positions only belong to the currently selected scene. A cold request
// must not open every other city table. Cache empty maps as well as hits.
function mapCatalog(tables, map) {
    const name = 'worldmap_' + map
    const manifest = tableExportManifest(tables)
    if (manifest && !manifest.names.has(name)) return []
    const rows = tables.get(name)
    const rares = []
    for (const row of rows) {
        const spawner = tables.find('world_spawner', row.spawnerId)
        const rule = weeklyRareRebirth(spawner)
        if (!rule) continue
        const path = pathId(row, spawner)
        if (!path) continue
        ensure(
            spawner.objectType === 50 && row.cityId === map && row.initStatus === 0 && row.isstory === 0,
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
            map: map,
            row,
            spawner,
            rule,
            path,
            points: pathPoints(tables, path, map),
        })
    }
    return rares
}
export function weeklyRareKiboRows(tables, map) {
    let maps = catalogs.get(tables)
    if (!maps) catalogs.set(tables, (maps = new Map()))
    if (maps.has(map)) return maps.get(map)
    if (!uint(map) || tables.find('world_city', map)?.type !== 1) return []
    const rows = mapCatalog(tables, map)
    maps.set(map, rows)
    return rows
}
export function currentWeeklyRareCycle(tables, now, weekdays) {
    const start = worldGameDayStart(tables, now)
    const today = weekday(start)
    let elapsed = 7
    for (const scheduled of weekdays) elapsed = Math.min(elapsed, (today - scheduled + 7) % 7)
    if (elapsed < 7) return start - elapsed * day
    ensure(false, 'Weekly rare kibo refresh cycle is unavailable', ErrorCode.GameConfig)
}
function unlocked(tables, state) {
    let gate = guideGates.get(tables)
    if (!gate) {
        const row = tables.find('journey_guides_subCategory', policy.guideId)
        const [kind, task, node, ...extra] = String(row?.condition ?? '')
            .split('#')
            .map(Number)
        ensure(
            kind === 12045 && uint(task) && task > 0 && uint(node) && node > 0 && !extra.length,
            'Weekly rare kibo task gate is unavailable',
            ErrorCode.GameConfig,
        )
        gate = { task, node }
        guideGates.set(tables, gate)
    }
    return taskNodeCompleted(state, gate.task, gate.node)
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
function busy(state, rare) {
    const battle = state.combat
    if (battle?.map_id !== rare.map) return false
    if (policy.deferDuringCatchAnimation && readDraftField(battle, 'entities')?.[rare.root]?.catch_finish_pending)
        return true
    if (!policy.deferWhileInCombat) return false
    const graph = readDraftField(battle, 'hatred')
    const self = graph?.objects?.[rare.root]
    if (self?.target_obj_ids?.length || self?.player_obj_ids?.length) return true
    return [graph?.players, graph?.objects].some(
        (nodes) => nodes && Object.values(nodes).some((row) => row.target_obj_ids?.includes(rare.root)),
    )
}

// Read-only timer probe. A busy encounter must not start a write transaction on every tick.
export function weeklyRareDue(tables, state, now, locks) {
    const map = state.world.map_id
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return false
    for (const rare of weeklyRareKiboRows(tables, map)) {
        const claim = claimOf(worldView(state)?.[map + ':' + rare.row.id])
        if (
            claim &&
            currentWeeklyRareCycle(tables, now, rare.rule.weekdays) > claim.cycle &&
            !busy(state, rare) &&
            !locks?.ids.has(rare.row.id)
        )
            return true
    }
    return false
}
export function prepareWeeklyRareKibo(c, { publish = true } = {}) {
    const { tables, state, now } = c
    const map = state.world?.map_id
    if (state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return false
    const rows = weeklyRareKiboRows(tables, map)
    if (!rows.length) return false
    const roll = c.randomInt ?? defaultRandom
    let changed = false
    let updates
    for (const rare of rows) {
        const key = map + ':' + rare.row.id
        const previous = worldView(state)?.[key]
        const cycle = currentWeeklyRareCycle(tables, now, rare.rule.weekdays)
        const claim = claimOf(previous)
        if (claim?.cycle > cycle) continue
        if (claim?.cycle < cycle && (busy(state, rare) || c.refreshLocks?.ids.has(rare.row.id))) continue
        if (!unlocked(tables, state)) {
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
        const fresh = liveRecord(rare.row, previous, now, cycle, point, rare.points[point])
        // A full scene entry already carries all objects. During a running scene
        // a replacement also needs a fresh life for this reused static UUID.
        if (previous && state.combat?.map_id === map) {
            retireWorldEnemyLife(c, state.combat, rare)
            activateFixedWorldLife(c, rare, key, fresh, 'weekly:' + map + ':' + rare.row.id + ':' + cycle)
            if (publish) (updates ??= []).push(worldView(state)[key])
        } else putWorld(state, key, fresh)
        changed = true
    }
    if (updates) publishWorldRebirth(c, updates, true)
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
