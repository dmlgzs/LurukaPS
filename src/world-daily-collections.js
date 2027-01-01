import { readDraftField } from './dirty-rows.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { rotateWildEggs, rotateKnownEggRounds, replaceEgg, eggRoundDue } from './dynamic-wild-eggs.js'
import { dynamicWorldObjectSnapshot } from './world-object-aoi.js'
import { worldBossDailySnapshot } from './world-boss-daily.js'
import { ErrorCode } from './error-codes.js'
import { worldView, putWorld, hasWorldDraft } from './world-object-draft.js'
import { ensure } from './handlers/common.js'
import { tableExportManifest } from './table-source.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const day = 86400
// Current CN TimeUtility initializes timezone8; the reset hour comes from the
// current game table, independently of the player's simulated world clock.
const zone = 8 * 3600
const calendar = new WeakMap()
// StoryConst.StoryAlwaysShowTag is a visibility exception for breakables,
// independent of their spawner's WORT_DAILY schedule.
const storyAlwaysShowTag = '10000'

function clock(state) {
    const value = readDraftField(state, 'worldDailyCollectionClock')
    ensure(
        value === undefined || (value?.version === 1 && uint(value.next_time)),
        'Daily world collection clock is damaged',
        ErrorCode.GameConfig,
    )
    return value
}
function hour(tables) {
    if (!calendar.has(tables)) {
        const rows = tables.get('game').filter((row) => row.title === 'DAILY_REFRESH_TIME'),
            value = rows.length === 1 ? Number(rows[0].value) : NaN
        if (!Number.isInteger(value) || value < 0 || value > 23) {
            console.warn('[world-daily-collection]', JSON.stringify({ event: 'calendar-unavailable' }))
            calendar.set(tables, null)
        } else calendar.set(tables, value)
    }
    return calendar.get(tables)
}
export function nextWorldDailyBoundary(tables, time) {
    const reset = hour(tables)
    if (reset === null) return null
    const offset = zone - reset * 3600,
        next = (Math.floor((time + offset) / day) + 1) * day - offset
    ensure(uint(next) && next > time, 'Daily world collection boundary is invalid', ErrorCode.GameConfig)
    return next
}
// Only permanent task unlocks are independent of the daily resource life.
// A temporary appearance window or a scripted object still owns its reset.
function unlockedStep(tables, state, condition, cache) {
    if (!condition) return true
    if (cache?.has(condition)) return cache.get(condition)
    const match = /^12045#([1-9]\d*)#([1-9]\d*)$/.exec(condition)
    const task = match && tables.find('task', Number(match[1]))
    const active =
        task?.type === 1 &&
        task.canRepeat === 0 &&
        tables.find('common_condition', 12045)?.name === 'CompleteTaskStep' &&
        taskNodeFinishedCurrentAttempt(state, task.id, Number(match[2]))
    cache?.set(condition, active)
    return active
}
function ordinary(tables, state, row, spawner, record, gates) {
    // world_collecting lists traceable materials. Some daily resources,
    // including tree variants with real drops, have no entry in that list.
    return (
        !!row &&
        !!spawner &&
        tables.find('world_city', row.cityId)?.type === 1 &&
        spawner.objectType === 12 &&
        String(spawner.spawnerReborn) === '2' &&
        row.initStatus === 0 &&
        row.initialCompleteState === 0 &&
        row.isstory === 0 &&
        !row.referObject &&
        !row.disappearCond &&
        !row.statusReward &&
        (!row.commonTag || String(row.commonTag) === storyAlwaysShowTag) &&
        !row.randomEvtId &&
        !row.fsm &&
        !row.blueprint &&
        !spawner.fsm &&
        !spawner.blueprint &&
        !record?.expand_data?.dynamic_obj &&
        !record?.claims?.repair &&
        unlockedStep(tables, state, row.appearCond, gates)
    )
}
function progress(record) {
    const data = record.state_data
    return (
        record.complete ||
        record.active === false ||
        (data?.step ?? 0) > 0 ||
        data?.complete ||
        data?.cur_hp !== undefined ||
        data?.children?.length ||
        Object.keys(record.claims ?? {}).length ||
        (record.next_time ?? 0) > 0
    )
}
function deadline(tables, record, now) {
    const time = uint(record.time) && record.time > 0 ? record.time : null,
        explicit = uint(record.next_time) && record.next_time > 0 ? record.next_time : null
    if (explicit && (!time || explicit > time)) return explicit
    // An undated legacy completion cannot be backdated. Its next known daily
    // boundary is safe: preserve its claims today, then regenerate normally.
    return nextWorldDailyBoundary(tables, time ?? now)
}
function writeClock(state, next, rebuilt = false) {
    const old = clock(state)
    if (!old?.bySpawner || old.next_time !== next || (rebuilt && !old.taskSteps))
        state.worldDailyCollectionClock = {
            ...old,
            version: 1,
            next_time: next,
            bySpawner: true,
            ...(rebuilt ? { taskSteps: true } : {}),
        }
}

function eggDeadline(calendar, now, next) {
    for (const at of Object.values(calendar?.eggRounds ?? {})) if (at > now && (!next || at < next)) next = at
    return next
}
export function needsMapEggs(tables, state, map, now) {
    return !state.sharedTeamRun && eggRoundDue(tables, map, clock(state), now)
}
export function ensureMapEggs(c, map = c.state.world.map_id) {
    if (!needsMapEggs(c.tables, c.state, map, c.now)) return
    const old = clock(c.state) ?? { version: 1, next_time: 0 }
    const current = rotateWildEggs(c.tables, c.state, c.now, old, map)
    if (current !== old)
        c.state.worldDailyCollectionClock = { ...current, next_time: eggDeadline(current, c.now, old.next_time) }
}
export function worldDailyCollectionsDue(state, now) {
    if (state.sharedTeamRun) return false
    const value = clock(state)
    // The older spawner-only index omitted resources behind task steps.
    return !value?.bySpawner || !value.taskSteps || (value.next_time > 0 && value.next_time <= now)
}

function dailyScene(tables, map) {
    if (tables.find('world_city', map)?.type !== 1) return null
    const name = 'worldmap_' + map,
        manifest = tableExportManifest(tables)
    return !manifest || manifest.names.has(name) ? name : null
}

// Legacy saves can have completed objects but no derived calendar. Before
// the first timer tick only inspect the requested IDs, never the whole map.
export function dailyQueryDue(tables, state, now, ids) {
    if (!worldDailyCollectionsDue(state, now)) return false
    if (clock(state)) return true
    if (!Array.isArray(ids) || ids.length > 100) return false
    const map = state.world.map_id,
        records = worldView(state)
    let scene
    for (const id of ids) {
        if (!uint(id) || !id) continue
        const record = records?.[map + ':' + id]
        if (record?.complete !== true || record.expand_data?.dynamic_obj) continue
        const at = deadline(tables, record, now)
        if (at === null || at > now) continue
        scene ??= dailyScene(tables, map)
        if (!scene) return false
        const row = tables.find(scene, id)
        if (row && ordinary(tables, state, row, tables.find('world_spawner', row.spawnerId), record)) return true
    }
    return false
}

export function initializeWorldDailyCollections(tables, state, now, locks) {
    if (state.sharedTeamRun) return { resets: [], updates: [] }
    clock(state)
    if (hour(tables) === null) {
        // This is only a derived wake-up cache. Preserve primary records and
        // avoid repeated durable ticks while the calendar model is unavailable.
        writeClock(state, 0, true)
        return { resets: [], updates: [] }
    }
    ensure(uint(now), 'Daily world collection time is invalid', ErrorCode.GameConfig)
    const current = worldView(state) ?? {},
        resets = [],
        updates = [],
        undated = []
    let records = current,
        next = 0
    function save(key, value) {
        if (hasWorldDraft(state)) return putWorld(state, key, value)
        if (records === current) records = { ...current }
        records[key] = value
    }
    const scenes = new Map(),
        gates = new Map()
    for (const key of Object.keys(current)) {
        const record = current[key]
        if (!/^[1-9]\d*:[1-9]\d*$/.test(key) || !record || typeof record !== 'object') continue
        const split = key.indexOf(':'),
            map = Number(key.slice(0, split))
        if (!scenes.has(map)) scenes.set(map, dailyScene(tables, map))
        const name = scenes.get(map)
        if (!name) continue
        const id = Number(key.slice(split + 1))
        // Still validate declared map sources, including for inactive records.
        const row = tables.find(name, id)
        if (!row || !progress(record)) continue
        const spawner = tables.find('world_spawner', row.spawnerId)
        if (!ordinary(tables, state, row, spawner, record, gates)) continue
        if (!(uint(record.time) && record.time > 0) && !(uint(record.next_time) && record.next_time > 0))
            undated.push(key)
        const at = deadline(tables, record, now)
        if (at === null) continue
        if (at <= now) {
            const position = String(row.position)
                .split('|')
                .map((value) => Math.round(Number(value) * 100))
            ensure(
                position.length === 3 && position.every(Number.isSafeInteger),
                'Daily collection reset position is invalid',
                ErrorCode.GameConfig,
            )
            const fresh = {
                ...record,
                obj_id: id,
                active: true,
                complete: false,
                time: now,
                next_time: 0,
                last_reward_step: 0,
                pos: { x: position[0], y: position[1], z: position[2] },
                state_data: { step: 0, complete: false },
                claims: {},
            }
            save(key, fresh)
            resets.push({ map_id: map, obj: fresh })
        } else {
            next = next ? Math.min(next, at) : at
            if (record.next_time !== at || record.across_day !== true) {
                const scheduled = { ...record, next_time: at, across_day: true }
                save(key, scheduled)
                updates.push({ map_id: map, obj: scheduled })
            }
        }
    }
    if (records !== current) state.worldObjects = records
    const old = clock(state)
    if (old?.eggRounds) {
        const calendar = rotateKnownEggRounds(tables, state, now, old, updates, locks)
        if (calendar !== old) state.worldDailyCollectionClock = calendar
        next = eggDeadline(calendar, now, next)
    }
    writeClock(state, next, true)
    if (undated.length)
        console.warn(
            '[world-daily-collection]',
            JSON.stringify({
                event: 'undated-state-scheduled-without-backfill',
                count: undated.length,
                examples: undated.slice(0, 16),
            }),
        )
    return { resets, updates }
}

const mapObjects = (c, cmd, objs, extra) => {
    const { map_id, area_id } = c.state.world
    return { cmd, map_id, map_info: { creator_id: c.id, map_id, exist: true, area_id, ...extra, objs } }
}
export function replaceHeldEgg(c, id, groupId) {
    const updates = [],
        old = clock(c.state),
        current = replaceEgg(c.tables, c.state, old, c.state.world.map_id, id, groupId, updates, c.randomInt)
    if (current !== old) c.state.worldDailyCollectionClock = current
    if (updates.length)
        c.pushWorldObjects(
            mapObjects(
                c,
                47,
                updates.map(({ obj }) => obj),
            ),
        )
}

export function prepareWorldDailyCollections(c) {
    if (c.state.sharedTeamRun) return null
    if (!worldDailyCollectionsDue(c.state, c.now)) return null
    const changes = initializeWorldDailyCollections(c.tables, c.state, c.now, c.refreshLocks),
        messages = []
    for (const [kind, cmd] of [
        ['resets', 38],
        ['updates', 47],
    ]) {
        const objs = changes[kind]
            .filter((entry) => entry.map_id === c.state.world.map_id)
            .map(({ obj: { claims, ...obj } }) => obj)
        if (!objs.length) continue
        messages.push({
            value: mapObjects(c, cmd, objs, kind === 'resets' ? { default_objs: objs.map((obj) => obj.obj_id) } : {}),
            fullScene: objs.some((obj) => obj.expand_data?.battle_group || obj.expand_data?.random_battle_group),
        })
    }
    // OnRemoteDynamicObjInfosSync merges by ID. Withdraw the retired IDs
    // explicitly, or the cached map can show both generations at once.
    const remote = new Map()
    for (const { map_id, obj } of changes.updates) {
        if (map_id === c.state.world.map_id || !obj.expand_data?.dynamic_obj) continue
        if (!remote.has(map_id)) remote.set(map_id, [])
        if (!obj.active)
            remote.get(map_id).push({
                obj_id: obj.obj_id,
                active: false,
                complete: !!obj.complete,
                pos: obj.pos,
                expand_data: { dynamic_obj: obj.expand_data.dynamic_obj },
            })
    }
    return { changed: changes.resets.length > 0 || changes.updates.length > 0, messages, remote }
}
export function publishRemoteMap(c, map, retired = []) {
    if (c.refreshedRemoteMaps?.has(map)) return
    ensureMapEggs(c, map)
    sendDynamicMapSnapshot(c, map, retired)
}
// A 9200 creates a cache entry even when the client has never queried this
// map. Send all existing rows, without starting a new round on pickup.
export function sendDynamicMapSnapshot(c, map, retired = []) {
    const snapshot = dynamicWorldObjectSnapshot(c.tables, c.state, map)
    if (retired.length) snapshot.objs.unshift(...retired)
    ;(c.push ?? c.pushBefore)('SCProtoDynamicObjInfosSync', {
        ...snapshot,
        extra: { boss_refresh_infos: worldBossDailySnapshot(c.tables, c.state, map, c.now) },
    })
}
export function refreshWorldDailyCollections(c) {
    const plan = prepareWorldDailyCollections(c)
    if (!plan) return false
    for (const { value, fullScene } of plan.messages) {
        // Only legacy rows carrying battle data need scene and combat setup.
        // A tick already publishes raw map packets without scene side effects.
        if (!fullScene && c.pushWorldObjects) c.pushWorldObjects(value, { before: true })
        else (c.pushBefore ?? c.push)('CSProtoWorldMapSync', value)
    }
    for (const [map, retired] of plan.remote) {
        publishRemoteMap(c, map, retired)
        ;(c.refreshedRemoteMaps ??= new Set()).add(map)
    }
    return plan.changed
}

export function scheduleWorldDailyCollection(tables, state, row, spawner, record, now) {
    if (state.sharedTeamRun) return
    if (!ordinary(tables, state, row, spawner, record) || !progress(record)) return
    if (hour(tables) === null) return
    const at = deadline(tables, record, now)
    if (at === null) return
    record.next_time = at
    record.across_day = true
    const value = clock(state)
    writeClock(state, value?.next_time ? Math.min(value.next_time, at) : at)
}
