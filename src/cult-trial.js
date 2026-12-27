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
} from './cult-trial-clock.js'
import { combatEntityStates } from './combat-enemy-lifecycle.js'
import { worldView } from './world-object-draft.js'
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
import { recordCultTrialHistory } from './cult-trial-history.js'
import { cultActivityAttrExtra } from './cult-activity-attributes.js'
import { cultTrialAttributeChanges } from './growup-reward-modifiers.js'
import { cultExecutionPlan, validateCultExecutionRun } from './cult-execution.js'
import { cultBattleScore, CULT_SCORE_MODEL, CULT_SCORE_TAG } from './cult-scoring.js'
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
export function cultTrialStarMask(goals, score) {
    const thresholds = String(goals).split('|').map(Number)
    ensure(
        thresholds.length <= 31 && thresholds.every((x) => Number.isSafeInteger(x) && x >= 0),
        'Invalid cultivation score goals',
        ErrorCode.GameConfig,
    )
    return thresholds.reduce((mask, goal, index) => mask + (score >= goal ? 2 ** index : 0), 0)
}
export function refreshCultTrialResult(tables, state) {
    let run = state.cultTrial
    if (!run || run.map_id !== state.world.map_id || !run.current_wave || run.timeout_at_ms) return false
    const execution = executionFor(tables, run)
    run = state.cultTrial = { ...run }
    if (execution) run.execution_fingerprint = execution.fingerprint
    const current = currentTables(tables),
        trial = current.get('game_events_cul_trial').find((x) => x.trialId === run.trial_id),
        growup = run.archive ?? state.activities[run.activity_id].growup
    if (!run.score_rate) {
        const total = growup.growup_train_attr.reduce((n, x) => n + x.attr_value, 0)
        let rank = current.get('game_events_cul_rank')[0]
        for (const row of current.get('game_events_cul_rank')) if (total > row.needTotalAttr) rank = row
        run.score_rate = rank.coefficient
    }
    const scoring =
        execution?.scoreRows ?? current.get('game_events_cul_trial_wave').filter((x) => x.trialId === run.trial_id)
    const completed = execution?.waves.findIndex((wave) => wave.wave_id === (run.completed_waves ?? 0))
    const legacyFinal = run.battle_complete && run.score_model !== CULT_SCORE_MODEL && Number.isSafeInteger(run.score),
        score = legacyFinal
            ? run.score
            : cultBattleScore(tables, state, run, scoring, (wave, index) =>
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
        run.star_mask = cultTrialStarMask(trial.goal, score)
        run.star = String(trial.goal)
            .split('|')
            .map(Number)
            .filter((goal) => score >= goal).length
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
export function cultTrialSnapshot(state, { entering = false, includeObjects = true } = {}) {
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
        dungeon_instance_id: run.instance_id,
        score: run.score ?? 0,
        // CampaignInfo uses per-condition bits; GrowUpTrailData and reward
        // selection use the count stored in run.star instead.
        star: initial ? 0 : (run.star_mask ?? 0),
        star_values: [run.score ?? 0, run.score ?? 0, run.score ?? 0],
        win_values: [run.completed_waves ?? 0],
        lose_values: [0, 0],
        waves: initial ? 0 : (run.current_wave ?? 0),
        scene_datas: [
            {
                scene_id: run.map_id,
                scene_status: 0,
                cur_step: 0,
                objs: includeObjects ? (run.scene_objects ?? []) : [],
            },
        ],
    }
}
export function ensureCultTrialScene(tables, state, now, at = now * 1000) {
    expireCultClock(state, at)
    let run = state.cultTrial
    if (!run || state.world.map_id !== run.map_id) return false
    const waves = cultTrialWaves(tables, run),
        execution = executionFor(tables, run)
    run = state.cultTrial = { ...run }
    if (execution) run.execution_fingerprint = execution.fingerprint
    if (run.archive_id && run.status === 2 && run.real_start_time && !run.battle_complete) {
        const timed = String(tables.find('dungeon', run.dungeon_id)?.failCondition ?? '')
                .split('||')
                .find((text) => text.startsWith('2901#')),
            limit = timed ? Number(timed.split('#')[1]) : 0
        if (limit > 0 && cultElapsedMillis(run, now * 1000) >= limit * 1000) {
            run.status = 4
            run.battle_complete = true
            run.end_time = now
        }
    }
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
    const executableIds = waves.flatMap((wave) => wave.object_ids)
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
        if (!executableIds.includes(row.id)) continue
        const wave = waves.find((x) => x.object_ids.includes(row.id))
        record.complete = !!wave && wave.wave_id <= (run.completed_waves ?? 0)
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
        })
        const states = combatEntityStates(battle)
        const monsters = packs.map((_, slot) => {
            const uid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString(),
                definition = enemyDefinition(tables, state, uid)
            ensure(definition, 'Missing cultivation trial enemy attributes', ErrorCode.NoEnemyConf)
            const entity = (battle.entities[uid] = states[uid] ?? {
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
            battle_group: { monsters, world_indexes: visibleEnemySlots(monsters, combatEntityStates(battle)) },
        }
    }
    refreshCultTrialResult(tables, state)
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

function cultTrialWaves(tables, run) {
    const execution = executionFor(tables, run)
    if (execution) return execution.waves
    let rows = waveTables.get(tables)
    if (!rows) waveTables.set(tables, (rows = activityTables(tables).get('game_events_cul_trial_wave')))
    const waves = rows
        .filter((row) => row.trialId === run.trial_id)
        .sort((a, b) => a.waveId - b.waveId)
        .map((row) => ({
            wave_id: row.waveId,
            object_ids: String(row.worldMapId).split('|').filter(Boolean).map(Number),
        }))
    ensure(
        waves.length &&
            waves.every((wave) => wave.object_ids.length && wave.object_ids.every((id) => run.object_ids.includes(id))),
        'Cultivation trial wave configuration unavailable',
        ErrorCode.GameConfig,
    )
    return waves
}

export function isCompletedCultTrialGroup(tables, state, objectId) {
    const run = state.cultTrial
    if (!run || run.map_id !== state.world.map_id) return false
    if (worldView(state)?.[`${state.world.map_id}:${objectId}`]?.complete !== true) return false
    return cultTrialWaves(tables, run).some(
        (wave) => wave.wave_id <= (run.completed_waves ?? 0) && wave.object_ids.includes(objectId),
    )
}

export function isCultTrialPreloadGroup(tables, state, objectId) {
    const run = state.cultTrial
    if (!run) return false
    const record = worldView(state)?.[`${state.world.map_id}:${objectId}`]
    const waves = cultTrialWaves(tables, run),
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
export function syncCultTrialWave(c) {
    ensureCultTrialScene(c.tables, c.state, c.now, receiptMs(c))
    const run = c.state.cultTrial
    if (run.archive_id && run.battle_complete) publishCultTrialResult(c)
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
    c.push('CSProtoWorldMapSync', {
        cmd: 47,
        creator_id: c.id,
        map_id: run.map_id,
        extra_data: cultActivityAttrExtra(c.state),
        map_info: { creator_id: c.id, map_id: run.map_id, objs: run.scene_objects },
    })
    const infos = []
    const executableIds = cultTrialWaves(c.tables, run).flatMap((wave) => wave.object_ids)
    for (const object of run.scene_objects.filter((x) => x.active && executableIds.includes(x.obj_id))) {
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
    const waves = cultTrialWaves(c.tables, run)
    ensure(run.loading_complete_at, 'Cultivation scene has not finished loading', ErrorCode.InvalidLogic)
    run = c.state.cultTrial = { ...run }
    if (run.status === 2 && !run.current_wave && !run.battle_complete) {
        run.current_wave = waves[0].wave_id
        run.real_start_time = c.now
        startCultClock(c, run)
    }
    if (run.battle_complete) {
        if (run.archive_id) publishCultTrialResult(c)
        else c.activityCatalog.notify({ ...c, pushBefore: c.push }, true)
    }
    syncCultTrialWave(c)
}

export function advanceCultTrialCombat(c, ownedDeaths) {
    let run = c.state.cultTrial
    if (!run || run.map_id !== c.state.world.map_id || run.status !== 2 || !run.current_wave || run.battle_complete)
        return false
    const waves = cultTrialWaves(c.tables, run),
        position = waves.findIndex((x) => x.wave_id === run.current_wave),
        wave = waves[position]
    if (wave && ownedDeaths) settleDungeonPetFavor(c, ownedDeaths, wave.object_ids, { trial: true })
    if (
        !wave ||
        !wave.object_ids.every((id) => completedEnemyGroup(c.tables, c.state, ((3n << 56n) | BigInt(id)).toString()))
    ) {
        if (refreshCultTrialResult(c.tables, c.state)) {
            pushCultTrialLiveScore(c)
            c.push('CSProtoCampaignInfoSync', cultTrialSnapshot(c.state, { includeObjects: false }))
        }
        return false
    }
    // Fork only the few scene records on a completed wave. Ordinary hits keep
    // the existing in-memory combat path and do not persist or copy the world.
    run = c.state.cultTrial = { ...run }
    c.state.worldObjects = { ...c.state.worldObjects }
    for (const id of waves.flatMap((wave) => wave.object_ids)) {
        const key = run.map_id + ':' + id
        c.state.worldObjects[key] = { ...c.state.worldObjects[key] }
    }
    run.completed_waves = wave.wave_id
    if (waves[position + 1]) run.current_wave = waves[position + 1].wave_id
    else {
        run.battle_complete = true
        run.end_time = c.now
    }
    ensureCultTrialScene(c.tables, c.state, c.now, receiptMs(c))
    publishCultTrialResult(c)
    syncCultTrialWave(c)
    return true
}

export function recordCultTrialResult(tables, state, now) {
    const run = state.cultTrial
    if (!run?.battle_complete || run.result_published || run.timeout_at_ms) return false
    if (run.archive_id) return recordCultArchiveResult(tables, state, now)
    const trial = currentTables(tables)
        .get('game_events_cul_trial')
        .find((x) => x.trialId === run.trial_id)
    state.activities = { ...state.activities }
    const entry = (state.activities[run.activity_id] = { ...state.activities[run.activity_id] })
    const g = (entry.growup = structuredClone(entry.growup))
    g.trails[trial.phase - 1] = {
        trail_id: run.trial_id,
        star: run.star,
        score: String(run.score),
        rate: run.score_rate,
        guid: g.guid,
    }
    recordCultTrialHistory(entry, trial, g.trails[trial.phase - 1])
    run.result_published = true
    return true
}
export function publishCultTrialResult(c) {
    const rankBefore = c.state.cultRankRevision ?? 0
    if (recordCultTrialResult(c.tables, c.state, c.now)) {
        markAchievementSource(c.state, 'cultivation')
        if (c.state.cultTrial.archive_id) {
            if ((c.state.cultRankRevision ?? 0) !== rankBefore) {
                // A fatal report forks only combat roots. ActivitySync can advance another activity's calendar.
                c.state.activities = structuredClone(c.state.activities)
                c.activityCatalog.notify(c, true)
            }
            c.push(
                'CSProtoSyncArchiveGrowupData',
                growupArchiveSnapshot(c.activityCatalog, c.state, [c.state.cultTrial.activity_id]),
            )
        } else {
            // History/event normalization visits every visible activity, not
            // only this trial's growup row detached by recordCultTrialResult.
            // Detach once on result publication; ordinary hits keep sharing.
            c.state.activities = structuredClone(c.state.activities)
            c.activityCatalog.notify({ ...c, pushBefore: c.push }, true)
            c.push(
                'CSProtoSyncArchiveGrowupData',
                growupArchiveSnapshot(c.activityCatalog, c.state, [c.state.cultTrial.activity_id]),
            )
        }
    }
}
