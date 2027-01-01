import { randomInt as defaultRandom } from 'node:crypto'
import policy from '../configs/mass-kibo-policy.json' with { type: 'json' }
import { activityValid } from './activity-access.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { massKiboRow } from './mass-kibo-source.js'
import { preparedSystemAccess } from './system-access.js'
import { tableExportManifest } from './table-source.js'
import { configTime } from './time-definitions.js'
import { nextWorldDailyBoundary } from './world-daily-collections.js'
import { retireWorldEnemyActors } from './world-enemy-retirement.js'
import { deleteWorldObjectAoi } from './world-object-aoi.js'
import { putWorld, removeWorld, worldView } from './world-object-draft.js'

const ENEMY = 2,
    CIRCLE = 4,
    FLASH = 2,
    DAY = 86400
const models = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const numbers = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
const rootOf = (id) => ((3n << 56n) | BigInt(id)).toString()

// Each reborn position names its area through world_reborn_action.
function positions(tables) {
    const result = new Map()
    for (const point of tables.get('world_reborn_pos')) {
        if (!String(point.extraConfig ?? '').includes('displaySlots')) continue
        const rule = String(point.worldDiffRule).split('|')[0].split('#').map(Number)
        const [, spawner, area] = String(tables.find('world_reborn_action', rule[1])?.actionList).split('#').map(Number)
        if (tables.find('world_spawner', spawner)?.objectType !== 500) continue
        valid(!result.has(area), 'Mass kibo area has several positions')
        result.set(area, { id: point.id, map: point.sceneId, spawner, center: numbers(point.position) })
    }
    return result
}
function areaModel(tables, generator, points) {
    const [ruleId] = String(generator.ruleIdSet).split('#').map(Number),
        rule = tables.find('kibo_area_rule', ruleId),
        config = tables.find('kibo_area', Number(rule?.kiboAreaId)),
        chance = tables.find('kibo_area_prob', rule?.mainKiboProbKey),
        event = tables.get('game_events_kiboarea').find((row) => row.kiboAreaId === config?.id),
        activity = event && tables.find('game_events', event.groupid),
        point = points.get(config?.id),
        timeId = Number(generator.timelimit),
        window = policy.windows[timeId]?.map(configTime)
    valid(
        rule && config && chance && activity?.type === 230 && point?.center.length === 3 && window,
        'Mass kibo area references are incomplete',
    )
    valid(
        event.timelimit === timeId && window[0] < window[1] && !rule.itemId && !rule.duration,
        'Mass kibo area schedule is unsupported',
    )
    const groups = numbers(config.enemyGroups).map((groupId) => {
        const packs = numbers(tables.find('world_enemy_group', groupId)?.enemyList),
            enemy = tables.find('enemy', tables.find('enemy_pack', packs[0])?.enemyId)
        valid(packs.length === 1 && enemy, 'Mass kibo group needs one configured enemy')
        return { groupId, packId: packs[0], petId: enemy.petId }
    })
    const steps = numbers(chance.kiboAreaProbStep),
        limits = numbers(chance.kiboAreaProbStepNum),
        main = groups.find((group) => group.petId === rule.mainKiboId)
    valid(
        main && steps.length === limits.length && limits.at(-1) === -1 && steps.every(Number.isSafeInteger),
        'Mass kibo probability steps are malformed',
    )
    valid(chance.kiboSpecialType === FLASH && !chance.kiboAreaProbStepType, 'Mass kibo appearance is unsupported')
    valid(
        tables.find('world_spawner', config.spawnerID)?.objectType === 50 &&
            [config.radius, config.initEnemyCount, config.MiniEnemyCount, config.RelienishEnemyCount].every(positive) &&
            positive(config.kiboNumLimit),
        'Mass kibo area counts are malformed',
    )
    return { id: config.id, ruleId, config, point, groups, main, activity, timeId, window, steps, limits, chance }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const names = tableExportManifest(tables)?.names
    const areas = new Map()
    // The 1.0 export ships these tables empty.
    if (!names || names.has('kibo_area_generator')) {
        const rows = tables.get('kibo_area_generator'),
            points = rows.length ? positions(tables) : null
        for (const row of rows) {
            try {
                const area = areaModel(tables, row, points)
                areas.set(area.id, area)
            } catch (error) {
                if (error.code !== ErrorCode.GameConfig) throw error
                console.warn('[mass-kibo] ' + JSON.stringify({ generator: row.id, reason: error.message }))
            }
        }
    }
    const result = areas.size ? areas : null
    models.set(tables, result)
    return result
}
export function massKiboCommonTimes(tables) {
    return [...(model(tables)?.values() ?? [])].map(({ timeId, window }) => ({
        time_id: timeId,
        start_time: String(window[0]),
        end_time: String(window[1]),
    }))
}

const ledgerOf = (state) => readDraftField(state, 'massKibo')
function edit(state) {
    const ledger = structuredClone(ledgerOf(state)) ?? { version: 1, nextId: 70000000, rounds: {}, specials: {} }
    valid(ledger.version === 1 && ledger.rounds && ledger.specials, 'Saved mass kibo ledger is malformed')
    return (state.massKibo = ledger)
}
const roundsOf = (state) => Object.values(ledgerOf(state)?.rounds ?? {})
const recordOf = (state, round, id) => worldView(state)?.[`${round.map_id}:${id}`]
const openArea = (areas, now) => [...areas.values()].find(({ window }) => now >= window[0] && now < window[1])

function wireRound(round) {
    return {
        area_id: round.area_id,
        rule_id: round.rule_id,
        reborn_pos_id: round.reborn_pos_id,
        pre_start_time_stamp: round.start,
        start_time_stamp: round.start,
        spawner_object_id: round.object_id,
        kibo_objects: Object.entries(round.objects).map(([id, { group }]) => ({
            object_id: Number(id),
            expand_id: group,
        })),
        progress: {
            caught_count: round.caught,
            generated_count: round.generated,
            client_target_id: round.target,
            special_guarantee_generated: round.guaranteed,
            total_caught_count: round.total,
            special_generated_count: round.special_generated,
            special_catch_num: round.special_caught,
        },
    }
}
// 9180 replaces the client's directory. Tables without areas never send it.
export function massKiboSnapshot(tables, state) {
    if (!model(tables) || !ledgerOf(state)) return undefined
    return {
        records: roundsOf(state)
            .filter((round) => !round.ended)
            .map(wireRound),
    }
}
function wireObject(record) {
    const { claims, ...object } = record
    return object
}
// 9198 is a complete list: the client deletes missing enemies of an area.
function publishObjects(c, map) {
    const objs = []
    for (const round of roundsOf(c.state)) {
        if (round.map_id !== map || round.ended) continue
        for (const id of [round.object_id, ...Object.keys(round.objects)]) {
            const record = recordOf(c.state, round, id)
            if (record?.active) objs.push(wireObject(record))
        }
    }
    c.push('SCProtoDynamicObjRefreshNtf', { map_id: map, objs })
}

function catchPending(state, round) {
    if (state.combat?.map_id !== round.map_id) return false
    const entities = readDraftField(state.combat, 'entities')
    return [...Object.keys(round.objects), ...round.leaving].some((id) => entities?.[rootOf(id)]?.catch_finish_pending)
}
function engaged(state, round) {
    if (state.world.map_id !== round.map_id || state.combat?.map_id !== round.map_id) return false
    const graph = readDraftField(state.combat, 'hatred'),
        roots = new Set(Object.keys(round.objects).map(rootOf))
    if (!graph) return false
    for (const root of roots) {
        const self = graph.objects?.[root]
        if (self?.target_obj_ids?.length || self?.player_obj_ids?.length) return true
    }
    return [graph.players, graph.objects].some(
        (nodes) => nodes && Object.values(nodes).some((row) => row.target_obj_ids?.some((id) => roots.has(String(id)))),
    )
}
const busy = (state, round) => catchPending(state, round) || engaged(state, round)

function needsEnemies(area, state, round, now) {
    return (
        round.map_id === state.world.map_id &&
        Object.keys(round.objects).length < area.config.MiniEnemyCount &&
        round.generated < area.config.kiboNumLimit &&
        now >= round.quiet_until &&
        !catchPending(state, round)
    )
}
function unlocked(tables, state, area, now) {
    return (
        preparedSystemAccess(tables, state, policy.system) === true && activityValid(tables, area.activity, state, now)
    )
}
function cycleOf(tables, now) {
    const next = nextWorldDailyBoundary(tables, now)
    valid(next !== null, 'Daily refresh hour is unavailable')
    return next - DAY
}

// Read-only. The timer asks this on every tick.
export function massKiboDue(tables, state, now) {
    const areas = model(tables)
    if (!areas || state.sharedTeamRun) return false
    for (const round of roundsOf(state)) if (!round.ended && round.end <= now && !busy(state, round)) return true
    const area = openArea(areas, now)
    if (!area) return false
    const ledger = ledgerOf(state),
        round = ledger?.rounds[area.id]
    if (round && !round.ended && round.end > now) return needsEnemies(area, state, round, now)
    if (round && !round.ended) return false
    if (ledger?.request?.until > now && state.world.map_id === area.point.map) return false
    return unlocked(tables, state, area, now)
}

function allocate(state, ledger) {
    const used = new Set(Object.values(worldView(state) ?? {}).map((record) => record.obj_id))
    return () => {
        while (used.has(ledger.nextId)) ledger.nextId++
        ensure(ledger.nextId <= 99999999, 'Mass kibo identities are exhausted', ErrorCode.MassKiboNoPosition)
        return ledger.nextId++
    }
}
function dynamicRecord(area, round, id, pos, now, source_type, spawner_id, expand_id) {
    return {
        obj_id: id,
        active: true,
        complete: false,
        time: now,
        next_time: 0,
        pos,
        expand_data: {
            dynamic_obj: {
                refresh_pos_id: area.point.id,
                reborn_pos_id: area.point.id,
                area_id: area.id,
                rule_id: area.ruleId,
                spawner_id,
                expand_id,
                source_type,
            },
        },
        claims: { massKibo: { area: area.id, cycle: round.cycle } },
    }
}
const centimetres = ([x, y, z]) => ({ x: Math.round(x * 100), y: Math.round(y * 100), z: Math.round(z * 100) })
function rollSpecial(area, round, roll) {
    const { kiboSpecialNumLimit, kiboSpecialProbLimit } = area.chance
    if (kiboSpecialNumLimit && round.special_generated >= kiboSpecialNumLimit) return false
    if (kiboSpecialProbLimit && round.caught >= kiboSpecialProbLimit) return (round.guaranteed = true)
    const stage = area.limits.findIndex((limit) => limit === -1 || round.caught < limit)
    return roll(policy.probabilityScale) < area.steps[stage]
}
function spawn(c, area, ledger, round, count) {
    const roll = c.randomInt ?? defaultRandom,
        nextId = allocate(c.state, ledger),
        reach = area.config.radius * policy.scatter
    for (let left = Math.min(count, area.config.kiboNumLimit - round.generated); left > 0; left--) {
        const special = rollSpecial(area, round, roll),
            group = special ? area.main : area.groups[roll(area.groups.length)],
            angle = (roll(3600) / 1800) * Math.PI,
            distance = reach * Math.sqrt(roll(10001) / 10000),
            [x, y, z] = area.point.center,
            id = nextId()
        const record = dynamicRecord(
            area,
            round,
            id,
            centimetres([x + Math.cos(angle) * distance, y, z + Math.sin(angle) * distance]),
            c.now,
            ENEMY,
            area.config.spawnerID,
            group.groupId,
        )
        record.expand_data.battle_group = {
            monsters: [{}],
            world_indexes: [0],
            ...(special ? { special_index: 0, special_type: FLASH, color: 0, colorful: 0 } : {}),
        }
        putWorld(c.state, `${round.map_id}:${id}`, record)
        round.objects[id] = { group: group.groupId, ...(special ? { special: FLASH } : {}) }
        round.generated++
        if (special) round.special_generated++
    }
}
function forget(c, round, ids) {
    const roots = new Set(ids.map(rootOf))
    for (const id of ids) removeWorld(c.state, `${round.map_id}:${id}`)
    if (!roots.size || c.state.combat?.map_id !== round.map_id) return
    if (c.combatSessionId) deleteWorldObjectAoi(c, { u64s: [...roots] })
    retireWorldEnemyActors(c.state, c.state.combat, (id) => roots.has(String(id)))
}
function open(c, area) {
    const ledger = edit(c.state),
        cycle = cycleOf(c.tables, c.now),
        previous = ledger.rounds[area.id]
    if (previous) forget(c, previous, [...Object.keys(previous.objects), ...previous.leaving])
    delete ledger.request
    const round = (ledger.rounds[area.id] = {
        area_id: area.id,
        rule_id: area.ruleId,
        reborn_pos_id: area.point.id,
        map_id: area.point.map,
        cycle,
        start: Math.max(cycle, area.window[0]),
        end: Math.min(cycle + DAY, area.window[1]),
        object_id: allocate(c.state, ledger)(),
        objects: {},
        leaving: [],
        quiet_until: 0,
        caught: 0,
        generated: 0,
        special_generated: 0,
        special_caught: 0,
        guaranteed: false,
        target: '0',
        total: previous?.total ?? 0,
    })
    putWorld(
        c.state,
        `${round.map_id}:${round.object_id}`,
        dynamicRecord(
            area,
            round,
            round.object_id,
            centimetres(area.point.center),
            c.now,
            CIRCLE,
            area.point.spawner,
            area.id,
        ),
    )
    spawn(c, area, ledger, round, area.config.initEnemyCount)
    publishRound(c, round, true)
}
function publishRound(c, round, objects) {
    c.push('SCProtoMassKiboModify', { records: [wireRound(round)] })
    if (objects && round.map_id === c.state.world.map_id) publishObjects(c, round.map_id)
}
// The client keeps a visible special member after 9182, so it stays catchable
// here until the player leaves the map.
function close(c, round) {
    const entries = Object.entries(round.objects),
        kept = round.map_id === c.state.world.map_id ? entries.filter(([, row]) => row.special) : []
    c.push('SCProtoMassKiboDelete', { records: [wireRound(round)] })
    round.ended = true
    round.objects = Object.fromEntries(kept)
    forget(c, round, [
        round.object_id,
        ...entries.filter(([id]) => !round.objects[id]).map(([id]) => id),
        ...round.leaving,
    ])
    round.leaving = []
}

export function refreshMassKibo(c) {
    const { tables, state, now } = c
    if (!massKiboDue(tables, state, now)) return false
    const areas = model(tables)
    let changed = false
    if (roundsOf(state).some((round) => !round.ended && round.end <= now)) {
        for (const round of Object.values(edit(state).rounds))
            if (!round.ended && round.end <= now && !busy(state, round)) {
                close(c, round)
                changed = true
            }
        // A daily change opens the next round on the following tick.
        if (changed) return true
    }
    const area = openArea(areas, now)
    if (!area) return changed
    const round = ledgerOf(state)?.rounds[area.id]
    if (round && !round.ended) {
        if (!needsEnemies(area, state, round, now)) return changed
        const ledger = edit(state),
            current = ledger.rounds[area.id]
        forget(c, current, current.leaving)
        current.leaving = []
        spawn(c, area, ledger, current, area.config.RelienishEnemyCount)
        publishRound(c, current, true)
        return true
    }
    // Only the client knows which points its current tasks have cleared.
    if (state.world.map_id === area.point.map) {
        const key = cycleOf(tables, now)
        edit(state).request = { key, until: now + policy.positionReplySeconds }
        c.push('SCProtoMassKiboUsedPosReq', { req_key: key })
    } else open(c, area)
    return true
}
export function acceptMassKiboPositions(c, request) {
    const { tables, state, now } = c,
        areas = model(tables),
        pending = ledgerOf(state)?.request
    if (!areas || !pending || pending.key !== request.req_key) return {}
    const area = openArea(areas, now),
        round = area && ledgerOf(state).rounds[area.id]
    if (!area || state.world.map_id !== area.point.map || (round && !round.ended)) return {}
    if (pending.key !== cycleOf(tables, now) || !unlocked(tables, state, area, now)) return {}
    if (request.used_pos_list?.includes(area.point.id))
        edit(state).request = { key: pending.key, until: now + policy.blockedRetrySeconds }
    else open(c, area)
    return {}
}
// Scene construction sends the surviving records itself.
export function prepareMassKiboScene(c) {
    const { tables, state, now } = c
    if (!model(tables) || !ledgerOf(state)) return
    const stale = (round) => round.ended || round.end <= now
    if (roundsOf(state).some((round) => stale(round) || round.leaving.length) || ledgerOf(state).request) {
        const ledger = edit(state)
        delete ledger.request
        for (const round of Object.values(ledger.rounds)) {
            const gone = stale(round) ? [round.object_id, ...Object.keys(round.objects)] : []
            forget(c, round, [...gone, ...round.leaving])
            round.leaving = []
            if (!gone.length) continue
            round.ended = true
            round.objects = {}
        }
    }
}
// OnWorldMapCleared drops the cached members, so follow the map snapshot.
export function publishMassKiboScene(c) {
    const snapshot = massKiboSnapshot(c.tables, c.state)
    if (snapshot) c.push('SCProtoMassKiboSync', snapshot)
}

// Shape shared with publishWorldEnemyFinish.
export function massKiboFinishSource(tables, state, objectId) {
    const map = state.world.map_id,
        record = worldView(state)?.[`${map}:${objectId}`],
        row = massKiboRow(record, map)
    if (!row) return null
    const root = rootOf(objectId)
    return {
        root,
        members: [root],
        packIds: numbers(tables.find('world_enemy_group', row.expandId)?.enemyList),
        row,
        spawner: tables.find('world_spawner', row.spawnerId),
        groupId: row.expandId,
        rule: { type: 0 },
        retired: record.active === false,
    }
}
export function recordMassKiboRetirement(tables, state, entity, now, finishes) {
    if (!entity || entity.hp !== 0 || entity.alive_state !== 1 || state.sharedTeamRun || !ledgerOf(state)) return false
    const id = String(entity.uuid)
    if (!/^[1-9]\d*$/.test(id) || BigInt(id) >> 56n !== 3n || state.combat?.map_id !== state.world.map_id) return false
    const objectId = Number(BigInt(id) & 0xffffffffn),
        key = `${state.world.map_id}:${objectId}`,
        record = worldView(state)?.[key],
        areaId = record?.claims?.massKibo?.area,
        object = ledgerOf(state).rounds[areaId]?.objects[objectId]
    if (!object || id !== rootOf(objectId) || record.active === false) return false
    const ledger = edit(state),
        round = ledger.rounds[areaId]
    delete round.objects[objectId]
    round.leaving.push(objectId)
    round.quiet_until = now + policy.replenishDelaySeconds
    round.target = id
    round.changed = true
    if (entity.captured) {
        round.caught++
        round.total++
        if (object.special) {
            round.special_caught++
            const activity = model(tables)?.get(areaId)?.activity.id
            const counts = (ledger.specials[activity] ??= {})
            counts[object.special] = (counts[object.special] ?? 0) + 1
        }
    }
    putWorld(state, key, { ...record, active: false, time: now })
    finishes?.set(id, { source: massKiboFinishSource(tables, state, objectId), id })
    return true
}
export function publishMassKiboProgress(c) {
    if (!roundsOf(c.state).some((round) => round.changed)) return
    const records = []
    for (const round of Object.values(edit(c.state).rounds)) {
        if (!round.changed) continue
        delete round.changed
        if (!round.ended) records.push(wireRound(round))
    }
    if (records.length) c.push('SCProtoMassKiboModify', { records })
}

// 13128|activity|appearance|count, the specials caught inside its areas.
export function massKiboCatchRule(tables, tokens, activityId) {
    return (
        tokens.length === 4 &&
        tokens[0] === 13128 &&
        tokens.slice(1).every(positive) &&
        tokens[1] === activityId &&
        tokens[2] === FLASH &&
        tables.find('game_events', activityId)?.type === 230
    )
}
export const massKiboCatchValue = (state, tokens) => ledgerOf(state)?.specials[tokens[1]]?.[tokens[2]] ?? 0
