import { growupTrialAttributeChanges, growupTrialMoneyReward } from './growup-trial-rewards.js'
import { settleDungeonPetFavor } from './dungeon-pet-favor.js'
import { markAchievementSource } from './dirty-rows.js'
import { pushEnemyBattleInfo } from './combat-hp-wire.js'
import { ErrorCode } from './error-codes.js'
import {
    cultPausedMillis,
    cultElapsedMillis,
    startCultClock,
    publishCultClock,
    expireCultClock,
    restoreCultArchiveClock,
} from './cult-trial-clock.js'
import { indexCombatGroupMembers, combatEntityView } from './combat-enemy-lifecycle.js'
import { worldView, putWorld } from './world-object-draft.js'
import { sameData } from './plain-data.js'
import { activateSceneCombatGroup } from './scene-combat-group-lifecycle.js'
import { visibleEnemySlots } from './enemy-group-visibility.js'
import fs from 'node:fs'
import { ensure } from './handlers/common.js'
import { combatState } from './combat-state.js'
import { enemyDefinition } from './enemy-state.js'
import { WorldObjectCatalog } from './world-objects.js'
import { completedEnemyGroup } from './enemy-group-completion.js'
import { activityTables } from './activity-tables.js'
import { recordCultArchiveResult } from './cult-archive-trial.js'
import { growupArchiveSnapshot } from './growup-archive.js'
import { cultStarCount, cultTrialStarMask, recordCultInstance, recordCultTrialHistory } from './cult-trial-history.js'
export { cultTrialStarMask } from './cult-trial-history.js'
import { cultActivityAttrExtra } from './cult-activity-attributes.js'
import { cultTrialAttributeChanges } from './growup-reward-modifiers.js'
import { cultExecutionPlan, validateCultExecutionRun } from './cult-execution.js'
import { cultAttributeRank, cultBattleScore, CULT_SCORE_MODEL, CULT_SCORE_TAG } from './cult-scoring.js'
const routes = new Map(
    JSON.parse(fs.readFileSync(new URL('../configs/cult-trial-routes.json', import.meta.url))).routes.map((x) => [
        x.trial_id,
        x,
    ]),
)
const waveTables = new WeakMap()
const scoreTables = new WeakMap()
function currentTables(tables) {
    let current = scoreTables.get(tables)
    if (!current) scoreTables.set(tables, (current = activityTables(tables)))
    return current
}
function executionFor(tables, run) {
    const plan = cultExecutionPlan(tables, routes.get(run.trial_id))
    validateCultExecutionRun(plan, run)
    return plan
}
export function refreshCultTrialResult(tables, state, layout) {
    let run = state.cultTrial
    if (
        !run ||
        run.map_id !== state.world.map_id ||
        !run.current_wave ||
        run.timeout_at_ms ||
        (run.archive_id && run.result_published)
    )
        return false
    const { execution, scoreRows } = layout ?? cultTrialLayout(tables, run)
    run = state.cultTrial = { ...run }
    if (execution) run.execution_fingerprint = execution.fingerprint
    const current = currentTables(tables),
        trial = current.get('game_events_cul_trial').find((x) => x.trialId === run.trial_id),
        growup = run.archive ?? state.activities[run.activity_id].growup
    ensure(trial, 'Cultivation trial configuration unavailable', ErrorCode.ActivityInvalidGrowUpConf)
    if (!run.score_rate)
        run.score_rate = cultAttributeRank(current, trial.systemId, growup.growup_train_attr).coefficient
    const completed = execution?.waves.findIndex((wave) => wave.wave_id === (run.completed_waves ?? 0))
    const legacyFinal = run.battle_complete && run.score_model !== CULT_SCORE_MODEL && Number.isSafeInteger(run.score),
        score = legacyFinal
            ? run.score
            : cultBattleScore(tables, state, run, scoreRows, (wave, index) =>
                  execution ? index <= completed : wave.waveId <= (run.completed_waves ?? 0),
              ),
        old = run.score
    if (!legacyFinal) run.score_model = CULT_SCORE_MODEL
    run.score = score
    if (!run.archive_id) run.star_mask = cultTrialStarMask(trial.goal, score)
    if (run.battle_complete) {
        if (run.archive_id) {
            run.star_mask = 0
            run.star = 0
            run.attr_changes = []
            if (run.status === 2) run.status = 3
            return old !== score
        }
        run.star = cultStarCount(run.star_mask)
        run.status = run.star > 0 ? 3 : 4
        run.attr_changes = []
        if (run.star) {
            run.attr_changes = growupTrialAttributeChanges(current, growup, trial, run.star)
            run.money_reward = growupTrialMoneyReward(current, growup, trial, run.star)
        }
    }
    return old !== score
}
export function cultTrialRoute(tables, catalog, activityId, trialId) {
    const activity = catalog.rows.find((x) => x.id === activityId && x.type === 60)
    const trial = catalog.tables
        .get('game_events_cul_trial')
        .find((x) => x.trialId === trialId && x.systemId === activity?.systemId)
    ensure(trial, 'Trial does not belong to cultivation activity')
    const route = routes.get(trialId),
        dungeon = route && tables.find('dungeon', route.dungeon_id),
        city = route && tables.find('world_city', route.scene_id),
        point = route && tables.find('world_borthpos', route.point_id)
    ensure(
        route && trial.dungeonId === dungeon?.id && city?.type === 27 && point?.cityId === city.id,
        'Cultivation trial scene mapping unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    cultExecutionPlan(tables, route)
    return { activity, trial, route, dungeon, point }
}
export function cultTrialSnapshot(state, { entering = false } = {}) {
    const run = state.cultTrial,
        endMs = run.timeout_at_ms ?? (run.end_time ?? 0) * 1000,
        initial = entering && !run.current_wave && !run.battle_complete
    return {
        start_time: run.start_time,
        real_start_time: run.real_start_time
            ? Math.trunc(
                  ((run.clock_battle_start_ms ?? run.real_start_time * 1000) - (run.clock_battle_pause_ms ?? 0)) / 1000,
              )
            : 0,
        end_time: run.end_time ? Math.trunc((endMs - cultPausedMillis(run, endMs)) / 1000) : 0,
        total_elapse_time: String(
            run.elapsed_seconds ??
                Math.trunc(cultElapsedMillis(run, (run.end_time ?? run.real_start_time ?? 0) * 1000) / 1000),
        ),
        status: initial ? 2 : run.status,
        dungeon_id: run.dungeon_id,
        cur_scene_id: run.map_id,
        // The current wire uses the dungeon ID; the local instance counter
        // is private to combat, retries and rank receipts.
        dungeon_instance_id: run.dungeon_id,
        score: run.score ?? 0,
        // CampaignInfo uses per-condition bits; GrowUpTrailData and reward
        // selection use the count stored in run.star instead.
        star: initial ? 0 : (run.star_mask ?? 0),
        waves: initial ? 0 : (run.current_wave ?? 0),
        scene_datas: [
            {
                scene_id: run.map_id,
                scene_status: run.scene_complete ? 1 : 0,
                win_values: run.current_wave && run.scene_progress !== undefined ? [run.scene_progress] : [],
                cur_step: 0,
                // Object states and their combat data travel in 9103.
                objs: [],
            },
        ],
    }
}
export function ensureCultTrialScene(tables, state, now, at = now * 1000, layout) {
    restoreCultArchiveClock(tables, state)
    expireCultClock(state, at)
    let run = state.cultTrial
    if (!run || state.world.map_id !== run.map_id) return false
    // Check the updated wave cursor even when reusing this request's
    // validated table layout. Never carry a plan across requests.
    if (layout) validateCultExecutionRun(layout.execution, run)
    else layout = cultTrialLayout(tables, run)
    const { waves, execution } = layout
    run = state.cultTrial = { ...run }
    if (execution) run.execution_fingerprint = execution.fingerprint
    // Current CulTrialLevelUnit.SetReconnectLimitTime subtracts this exact
    // server elapsed value. Do not reset it or a completed result on re-entry.
    if (run.real_start_time) run.elapsed_seconds = Math.trunc(cultElapsedMillis(run, at) / 1000)
    const world = new WorldObjectCatalog(tables),
        rows = world.get('worldmap_' + run.map_id),
        records = (state.worldObjects = { ...state.worldObjects })
    for (const row of rows) {
        const key = run.map_id + ':' + row.id
        if (records[key]) records[key] = { ...records[key] }
    }
    if (!run.initialized) {
        for (const key of Object.keys(records)) if (key.startsWith(run.map_id + ':')) delete records[key]
        delete state.combat
        run.initialized = true
    }
    const battle = combatState(state, now)
    const groupMembers = indexCombatGroupMembers(battle)
    // 2500 can select a spawner or a specific instance. Count accepted
    // groups from this run only, not preloads or metadata-only waves.
    const condition = String(tables.find('dungeon_scene', run.map_id)?.victoryCondition ?? '')
        .split('#')
        .map(Number)
    const [kind, spawner, tag, object, required] = condition
    const tracksGroups =
        condition.length === 5 && kind === 2500 && tag === 0 && (spawner > 0 || object > 0) && required > 0
    let completedGroups = 0
    const byObject = new Map()
    for (const wave of waves) for (const id of wave.object_ids) if (!byObject.has(id)) byObject.set(id, wave)
    for (const row of rows) {
        const key = run.map_id + ':' + row.id,
            values = String(row.position)
                .split('|')
                .map((x) => Math.round(Number(x) * 100))
        ensure(
            values.length === 3 && values.every(Number.isFinite),
            'Invalid cultivation trial object position',
            ErrorCode.GameConfig,
        )
        const record = (records[key] ??= {
            obj_id: row.id,
            active: row.initStatus !== 1,
            complete: false,
            pos: { x: values[0], y: values[1], z: values[2] },
            state_data: { step: 0, complete: false },
            time: run.start_time,
            next_time: 0,
        })
        // Also repair an older cached object, not just a newly-created row.
        record.time = run.start_time
        record.next_time = 0
        const wave = byObject.get(row.id)
        if (!wave) continue
        record.complete = !!wave && wave.wave_id <= (run.completed_waves ?? 0)
        if (
            record.complete &&
            tracksGroups &&
            (!spawner || row.spawnerId === spawner) &&
            (!object || row.id === object)
        )
            completedGroups++
        record.active =
            !!wave && wave.wave_id === run.current_wave && !record.complete && run.status === 2 && !run.battle_complete
        record.state_data = { ...record.state_data, complete: record.complete }
        const group = tables.find('world_enemy_group', row.expandId),
            packs = String(group?.enemyList ?? '')
                .split('|')
                .filter(Boolean)
        ensure(packs.length, 'Missing cultivation trial enemy group', ErrorCode.NoEnemyConf)
        activateSceneCombatGroup(state, run, row, packs, {
            kind: 'cult',
            phase: `wave:${wave?.wave_id ?? 'unmapped'}`,
            active: record.active,
            now,
            groupMembers,
        })
        const monsters = packs.map((_, slot) => {
            const uid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString(),
                definition = enemyDefinition(tables, state, uid)
            ensure(definition, 'Missing cultivation trial enemy attributes', ErrorCode.NoEnemyConf)
            const entity = (battle.entities[uid] = combatEntityView(battle, uid) ?? {
                uuid: uid,
                ...definition,
                hp: definition.max_hp,
                sp: 0,
                alive_state: 0,
                updated_at: now,
            })
            return {
                uid,
                obj_type: 3,
                id: definition.config_id,
                enemy_pack: definition.pack_id,
                level: definition.level,
                hp: entity.hp,
                obj_key: { obj_id: row.id, obj_index: slot, group_id: row.expandId },
                move: { pos: record.pos, move_status: 1, area_id: state.world.area_id },
            }
        })
        record.expand_data = {
            battle_group: { monsters, world_indexes: visibleEnemySlots(monsters, battle.entities) },
        }
    }
    run.scene_progress = tracksGroups ? Math.min(completedGroups, required) : undefined
    run.scene_complete = tracksGroups && completedGroups >= required
    refreshCultTrialResult(tables, state, layout)
    run = state.cultTrial
    if (run.battle_complete && run.status === 3) {
        // The scene's tagged chest is created by the client's victory graph.
        // Keep its server snapshot active so refresh cannot hide it again.
        for (const row of rows)
            if (
                world.find('world_spawner', row.spawnerId)?.objectType === 30 &&
                String(row.commonTag).split('|').includes('0')
            )
                records[run.map_id + ':' + row.id] = {
                    ...records[run.map_id + ':' + row.id],
                    active: !records[run.map_id + ':' + row.id].complete,
                }
    }
    run.scene_objects = rows.map((x) => {
        const { claims, ...wire } = records[run.map_id + ':' + x.id]
        return wire
    })
    return true
}

function cultTrialLayout(tables, run) {
    const execution = executionFor(tables, run)
    if (execution) return { execution, waves: execution.waves, scoreRows: execution.scoreRows }
    let rows = waveTables.get(tables)
    if (!rows) waveTables.set(tables, (rows = activityTables(tables).get('game_events_cul_trial_wave')))
    const scoreRows = rows.filter((row) => row.trialId === run.trial_id).sort((a, b) => a.waveId - b.waveId)
    const waves = scoreRows.map((row) => ({
        wave_id: row.waveId,
        object_ids: String(row.worldMapId).split('|').filter(Boolean).map(Number),
    }))
    ensure(
        waves.length &&
            waves.every((wave) => wave.object_ids.length && wave.object_ids.every((id) => run.object_ids.includes(id))),
        'Cultivation trial wave configuration unavailable',
        ErrorCode.GameConfig,
    )
    return { waves, scoreRows }
}

export function isCompletedCultTrialGroup(tables, state, objectId) {
    const run = state.cultTrial
    if (!run || run.map_id !== state.world.map_id) return false
    if (worldView(state)?.[`${state.world.map_id}:${objectId}`]?.complete !== true) return false
    return cultTrialLayout(tables, run).waves.some(
        (wave) => wave.wave_id <= (run.completed_waves ?? 0) && wave.object_ids.includes(objectId),
    )
}

export function isCultTrialPreloadGroup(tables, state, objectId) {
    const run = state.cultTrial
    if (!run) return false
    const record = worldView(state)?.[`${state.world.map_id}:${objectId}`]
    const { waves } = cultTrialLayout(tables, run),
        next = run.current_wave ? waves[waves.findIndex((wave) => wave.wave_id === run.current_wave) + 1] : waves[0]
    return !!(
        run &&
        run.map_id === state.world.map_id &&
        run.status === 2 &&
        run.loading_complete_at &&
        !run.battle_complete &&
        record?.active === false &&
        !record.complete &&
        next?.object_ids.includes(objectId)
    )
}

const receiptMs = (c) => c.receivedAtMs ?? c.arena_now_ms ?? c.now * 1000
export function expireCultTrialRequest(c) {
    if (!expireCultClock(c.state, receiptMs(c))) return false
    syncCultTrialWave(c)
    return true
}
// The client merges 9103 by object ID. Keep full loading and explicit
// resync snapshots, but send only the wave boundary and changed props
// during a live transition. Always publish the new active roster.
function waveObjects(run, previous) {
    if (!previous || previous.length !== run.scene_objects.length) return run.scene_objects
    return run.scene_objects.filter((row, i) => {
        const before = previous[i]
        if (before?.obj_id !== row.obj_id || row.active !== before.active || row.complete !== before.complete)
            return true
        if (row.expand_data?.battle_group) return row.active
        return !sameData(row, before)
    })
}
export function syncCultTrialWave(c, layout = cultTrialLayout(c.tables, c.state.cultTrial), previous) {
    ensureCultTrialScene(c.tables, c.state, c.now, receiptMs(c), layout)
    const run = c.state.cultTrial
    if (run.battle_complete) publishCultTrialResult(c)
    pushCultTrialLiveScore(c)
    if (run.attr_changes?.length || run.money_reward)
        c.push('CSProtoActivityGrowUpAttrChangeSync', {
            activity_id: run.activity_id,
            change_type: 3,
            growup_attr_change: run.attr_changes,
            money: run.money_reward ?? 0,
        })
    publishCultClock(c)
    c.push('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state))
    const objects = waveObjects(run, previous)
    c.push('CSProtoWorldMapSync', {
        cmd: 47,
        creator_id: c.id,
        map_id: run.map_id,
        extra_data: cultActivityAttrExtra(c.state),
        map_info: { creator_id: c.id, map_id: run.map_id, objs: objects },
    })
    const infos = []
    const activeWave = layout.waves.find((w) => w.wave_id === run.current_wave)
    if (!activeWave || run.status !== 2) return
    for (const object of objects) {
        if (!object.active || !activeWave.object_ids.includes(object.obj_id)) continue
        const monsters = object.expand_data.battle_group.monsters.filter((x) => x.hp > 0)
        if (!monsters.length) continue
        // SinglePlayerDungeon owns its static groups locally. Multiplayer AOI
        // appear/control messages are rejected by the CBT3 client in mode 5.
        infos.push(...monsters.map((x) => ({ uuid: x.uid, hp: x.hp, sp: 0, alive_state: 0, reason: 1 })))
    }
    if (infos.length) pushEnemyBattleInfo(c, { infos })
}
function pushCultTrialLiveScore(c) {
    const run = c.state.cultTrial
    if (run.status === 2)
        c.push('CSProtoCampaignChallengeTagsNtf', {
            tags_list: [{ tag_type: CULT_SCORE_TAG, tag_progress: String(run.score ?? 0) }],
        })
}

function activeCultScene(c) {
    const run = c.state.cultTrial
    ensure(run && run.map_id === c.state.world.map_id, 'Not in the active cultivation scene', ErrorCode.NotInCultTrial)
    ensure([2, 3, 4].includes(run.status), 'Cultivation trial is not active', ErrorCode.ActivityGrowUpInvalidStage)
    return run
}

export function loadCultTrialScene(c) {
    const run = activeCultScene(c)
    c.state.cultTrial = { ...run, loading_complete_at: run.loading_complete_at ?? c.now }
    syncCultTrialWave(c)
}

export function startCultTrialBattle(c) {
    let run = activeCultScene(c)
    const layout = cultTrialLayout(c.tables, run)
    ensure(run.loading_complete_at, 'Cultivation scene has not finished loading', ErrorCode.InvalidLogic)
    run = c.state.cultTrial = { ...run }
    let previous
    if (run.status === 2 && !run.current_wave && !run.battle_complete) {
        previous = run.scene_objects
        run.current_wave = layout.waves[0].wave_id
        run.real_start_time = c.now
        startCultClock(c, run)
    }
    if (run.battle_complete) {
        if (run.archive_id) publishCultTrialResult(c)
        else c.activityCatalog.notify({ ...c, pushBefore: c.push }, true)
    }
    syncCultTrialWave(c, layout, previous)
}

// 9103 BATTLE_FINISH preserves the original slot indices. Only dead
// members have a body on the wire; the saved roster stays complete.
function publishPartialCultDeaths(c, run, wave, deaths) {
    if (!deaths?.size || !wave) return
    const updates = []
    let scene
    for (const objectId of wave.object_ids) {
        const key = run.map_id + ':' + objectId,
            record = worldView(c.state)?.[key],
            group = record?.expand_data?.battle_group
        if (!record?.active || record.complete || !group?.monsters?.some((m) => deaths.has(m.uid))) continue
        const states = Object.create(null)
        const monsters = group.monsters.map((m) => {
            const life = combatEntityView(c.state.combat, m.uid)
            if (!life || life.pack_id !== m.enemy_pack) return m
            states[m.uid] = life
            return m.hp === life.hp ? m : { ...m, hp: life.hp }
        })
        const world_indexes = visibleEnemySlots(monsters, states)
        const saved = putWorld(c.state, key, {
            ...record,
            expand_data: { ...record.expand_data, battle_group: { ...group, monsters, world_indexes } },
        })
        scene ??= run.scene_objects.slice()
        const index = scene.findIndex((o) => o.obj_id === objectId)
        if (index >= 0) {
            const { claims, ...wire } = saved
            scene[index] = wire
        }
        const sparse = monsters.map((m) => {
            const life = states[m.uid]
            return life?.hp === 0 && life.alive_state === 1
                ? { id: m.id, level: m.level, hp: 0, sp: life.sp ?? 0, time: life.updated_at ?? c.now }
                : {}
        })
        updates.push({
            obj_id: objectId,
            active: true,
            complete: false,
            time: c.now,
            next_time: 0,
            across_day: true,
            expand_data: { battle_group: { world_indexes, monsters: sparse } },
        })
    }
    if (!updates.length) return
    c.state.cultTrial = { ...run, scene_objects: scene }
    const packet = {
        cmd: 4,
        creator_id: c.id,
        map_id: run.map_id,
        map_info: { creator_id: c.id, map_id: run.map_id, objs: updates },
    }
    // HP was confirmed by combat. Partial retirement is not a scene reload.
    if (c.pushWorldObjects) c.pushWorldObjects(packet)
    else c.push('CSProtoWorldMapSync', packet)
}
export function advanceCultTrialCombat(c, ownedDeaths, deaths) {
    let run = c.state.cultTrial
    if (!run || run.map_id !== c.state.world.map_id || run.status !== 2 || !run.current_wave || run.battle_complete)
        return false
    const layout = cultTrialLayout(c.tables, run),
        { waves } = layout,
        position = waves.findIndex((x) => x.wave_id === run.current_wave),
        wave = waves[position]
    if (wave && ownedDeaths) settleDungeonPetFavor(c, ownedDeaths, wave.object_ids, { trial: true })
    if (
        !wave ||
        !wave.object_ids.every((id) => completedEnemyGroup(c.tables, c.state, ((3n << 56n) | BigInt(id)).toString()))
    ) {
        publishPartialCultDeaths(c, run, wave, deaths)
        if (refreshCultTrialResult(c.tables, c.state, layout)) {
            pushCultTrialLiveScore(c)
            c.push('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state))
        }
        return false
    }
    // Scene synchronization owns the world-object copy and final scoring.
    run = c.state.cultTrial = { ...run }
    run.completed_waves = wave.wave_id
    if (waves[position + 1]) run.current_wave = waves[position + 1].wave_id
    else {
        run.battle_complete = true
        run.end_time = c.now
    }
    syncCultTrialWave(c, layout, run.scene_objects)
    return true
}

export function recordCultTrialResult(tables, state, now) {
    const run = state.cultTrial
    if (!run?.battle_complete || run.result_published) return false
    if (run.archive_id) return recordCultArchiveResult(tables, state, now)
    if (run.timeout_at_ms) return false
    const trial = currentTables(tables)
        .get('game_events_cul_trial')
        .find((x) => x.trialId === run.trial_id)
    state.activities = { ...state.activities }
    // Battle reports can share frozen activity roots. Only this event needs
    // a writable runtime for the result and its subsequent 10400 projection.
    const entry = (state.activities[run.activity_id] = structuredClone(state.activities[run.activity_id]))
    const g = entry.growup
    g.trails[trial.phase - 1] = {
        trail_id: run.trial_id,
        star: run.star,
        score: String(run.score),
        rate: run.score_rate,
        guid: g.guid,
    }
    recordCultTrialHistory(entry, trial, g.trails[trial.phase - 1])
    recordCultInstance(entry, run)
    run.result_published = true
    return true
}
export function publishCultTrialResult(c) {
    const rankBefore = c.state.cultRankRevision ?? 0
    if (!recordCultTrialResult(c.tables, c.state, c.now)) return
    markAchievementSource(c.state, 'cultivation')
    const run = c.state.cultTrial,
        catalog = c.activityCatalog
    if (!run.archive_id || (c.state.cultRankRevision ?? 0) !== rankBefore) {
        const row = catalog.rows.find((x) => x.id === run.activity_id)
        // Ranking changes affect only this activity. Keep the full refresh
        // for calendar changes and an activity that closed during combat.
        const output = { ...c, pushBefore: c.push }
        if (catalog.due(c.state, c.now) || (run.archive_id && !catalog.active(row, c.state, c.now))) {
            c.state.activities = structuredClone(c.state.activities)
            catalog.notify(output, true)
        } else catalog.notifyOne(output, row, false, { skipEconomy: true })
    }
    if (run.archive_id) {
        c.push('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(catalog, c.state, [run.activity_id]))
    } else {
        const instance = c.state.activities[run.activity_id].cultInstances?.[run.dungeon_id]
        if (run.status === 3 && instance) c.push('CSProtoInstanceInfoSync', { infos: [instance] })
    }
}
