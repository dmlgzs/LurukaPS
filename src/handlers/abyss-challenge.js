import { campaignReceiptMillis } from '../solo-campaign-time.js'
import { createAbyssRun, installAbyssFormation, abyssDungeonInfo, abyssActorInfo } from '../abyss-run.js'
import { acknowledgeAbyssSceneLoaded, ensureAbyssScene } from '../abyss-scene.js'
import { abyssTables, abyssModeLevels } from '../abyss-catalog.js'
import { abyssDataSnapshot, abyssLevelInfo, abyssWireData } from '../abyss-data.js'
import { prepareAbyssRotation, rememberRotationWin } from '../abyss-rotation-carry.js'
import { rotationTeam } from '../abyss-roster.js'
import { worldSync, WORLD_MAP_CMD_ENTER } from './world.js'
import { ensure } from './common.js'
import { ErrorCode } from '../error-codes.js'
import { startAbyssBattle, advanceAbyssCombat, abyssTaskTags, requireAbyssRun } from '../abyss-battle.js'
import { publishAbyssClock } from '../abyss-clock.js'
import { clearAbyssEnemyPresence } from '../abyss-presence.js'
import { nextAbyssRoom, clearAbyssRuntime, retryAbyssRoom, syncAbyssParty } from '../abyss-flow.js'
import { abyssLevelRecord, abyssModeRecord } from '../abyss-run.js'
import { finishAbyssIntro, publishAbyssIntro } from '../abyss-intro.js'
import { publishAbyssMonsterBuffs, publishAbyssHeroMapElements } from '../abyss-buffs.js'

import { dungeonEntryCooldowns } from '../dungeon-entry-cooldowns.js'
import cooldownPolicy from '../../configs/dungeon-entry-cooldown-policy.json' with { type: 'json' }

export function publishAbyssEntry(c, { fresh = false } = {}) {
    const run = c.state.abyssRun,
        tables = abyssTables(c.tables)
    if (!run.task_tags || run.phase === 'running' || run.phase === 'intro')
        run.task_tags = abyssTaskTags(c.tables, run, c.now, false, c.arena_now_ms)
    // A full scene entry replaces the client's creation registry. Its graph
    // readiness report will re-admit only the still-active room groups.
    clearAbyssEnemyPresence({ ...c, push: c.pushBefore ?? c.push })
    // Prime a stopped epoch before a replayed marker can initialize the client
    // timer.9509 later restores the actual room elapsed time after graph load.
    publishAbyssClock({ ...c, push: c.pushBefore }, { bootstrap: true })
    // Prime map elements before group7 can create a new half's heroes. The
    // standard cmd47 map delta does not enter a scene or replace its objects.
    publishAbyssHeroMapElements({ ...c, push: c.pushBefore })
    installAbyssFormation(c.state)
    ensureAbyssScene(c.tables, c.state, c.now, campaignReceiptMillis(c))
    // The copy records must precede formation activation. FO30/31 identities
    // populate separate client cache entries and keep real inventory intact.
    c.pushBefore('CSProtoAbyssHeroInfoSync', abyssActorInfo(c.state))
    c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [c.state.player.group_mgrs.find((x) => x.type === 7)] })
    syncAbyssParty({ ...c, push: c.pushBefore })
    c.pushBefore('SCProtoAbyssDungeonInfoSync', abyssDungeonInfo(c.state))
    publishAbyssMonsterBuffs(c)
    c.pushBefore('SCProtoAbyssLevelInfoUpdate', {
        mode: run.mode,
        level_info: abyssLevelInfo(
            tables,
            run.mode,
            run.level_id,
            abyssLevelRecord(c.state, run.mode, run.level_id, run.rotation_id),
        ),
    })
    // 10006 includes both halves. Reset only the current FO30/31 copies.
    const cooldowns =
        fresh && cooldownPolicy.localFreshOrRetry.abyss
            ? dungeonEntryCooldowns(c, [...Object.values(run.heroAttrs), ...Object.values(run.petAttrs)])
            : []
    for (const row of cooldowns) c.pushBefore('CSProtoSkillChgNtf', row)
    worldSync({ ...c, push: c.pushBefore }, {}, WORLD_MAP_CMD_ENTER, true, { freshAttempt: fresh })
    for (const row of cooldowns) c.pushBefore('CSProtoSkillChgNtf', row)
}
export function enterAbyssScene(c, r = {}) {
    ensure(
        c.state.abyssRun?.map_id === c.state.world.map_id && (!r.scene_id || r.scene_id === c.state.world.map_id),
        'Abyss scene is not active',
        ErrorCode.AbyssInvalidDungeonID,
    )
    requireAbyssRun(c)
    publishAbyssEntry(c)
    publishAbyssIntro(c)
    advanceAbyssCombat(c)
    return {}
}
function entrance(c, run) {
    const target = run.return_world
    ensure(
        target && [1, 3, 7].includes(c.tables.find('world_city', target.map_id)?.type),
        'Saved abyss entrance is unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    ensure(
        target.pos && ['x', 'y', 'z'].every((k) => Number.isSafeInteger(target.pos[k])),
        'Saved abyss entrance position is malformed',
        ErrorCode.GameConfig,
    )
    return structuredClone(target)
}

// The final settlement opens the next level's preparation page directly.
// Its 11451 starts a new instance. 11458 is reserved for rooms in one level.
function retireCompletedLevel(c, request) {
    const run = requireAbyssRun(c)
    acknowledgeAbyssSceneLoaded(c.tables, c.state)
    ensure(
        run.phase === 'won' &&
            run.part_index === run.rooms.length - 1 &&
            run.challenges.length === run.rooms.length &&
            run.challenges.every((part) => part.win) &&
            abyssLevelRecord(c.state, run.mode, run.level_id, run.rotation_id)?.passed,
        'An abyss challenge is already active',
        ErrorCode.AbyssLocatedMapLimit,
    )
    const { levels } = abyssModeLevels(abyssTables(c.tables), run.mode, c.now)
    const index = levels.indexOf(run.level_id)
    ensure(
        request.mode === run.mode && index >= 0 && levels[index + 1] === request.abyss_level,
        'Expected the next level in the current abyss mode',
        ErrorCode.AbyssInvalidChallengeLevel,
    )
    const target = entrance(c, run)
    const exit = clearAbyssRuntime({ ...c, push: c.pushBefore }, { checkpoint: false })
    // Restore the original entry context for normal challenge validation.
    // Only publish the final destination, never enter the world in between.
    Object.assign(c.state.world, target)
    return exit.party
}

export function registerAbyssChallenge(on) {
    on('AbyssBossIntroDone', finishAbyssIntro)
    on('AbyssChallengeReset', (c, r) => {
        const tables = abyssTables(c.tables),
            context = abyssModeLevels(tables, r.mode, c.now),
            level = tables.find('abbys_level', r.abyss_level),
            run = c.state.abyssRun
        ensure(
            level?.mode === r.mode && context.levels.includes(level.id),
            'Invalid abyss reset level',
            ErrorCode.AbyssInvalidLevel,
        )
        ensure(
            !run || (run.mode === r.mode && run.level_id === level.id),
            'Cannot reset another active abyss challenge',
            ErrorCode.AbyssInvalidChallengeLevel,
        )
        let abyssExit = null
        if (run) {
            Object.assign(c.state.world, entrance(c, run))
            abyssExit = clearAbyssRuntime({ ...c, push: c.pushBefore })
        }
        if (context.rotation) prepareAbyssRotation(tables, c.state, c.now, context.rotation)
        const mode = abyssModeRecord(c.state, r.mode, context.rotation),
            saved = mode.levels[level.id]
        if (saved) {
            if (context.rotation && saved.passed && !mode.bestWin)
                rememberRotationWin(tables, c.state.abyss, context.rotation)
            delete saved.resume
            saved.challenge_list = []
        }
        c.pushBefore('SCProtoAbyssLevelInfoUpdate', {
            mode: r.mode,
            level_info: abyssLevelInfo(
                tables,
                r.mode,
                level.id,
                saved,
                context.rotation ? rotationTeam(c.state, c.state.abyss.lastRotationHeroes) : undefined,
            ),
        })
        if (run) worldSync({ ...c, push: c.pushBefore }, {}, WORLD_MAP_CMD_ENTER, true, { abyssExit })
        return {}
    })
    on('AbyssChallengeRetry', (c) => {
        const run = retryAbyssRoom(c)
        publishAbyssEntry(c, { fresh: true })
        // is_retry tears down the old client manager, so it must be a one-shot
        // entry marker, never repeated by subsequent live wave updates.
        run.retry = false
        return {}
    })
    on('AbyssChallengeQuit', (c) => {
        const run = c.state.abyssRun
        if (!run) return {}
        Object.assign(c.state.world, entrance(c, run))
        const abyssExit = clearAbyssRuntime({ ...c, push: c.pushBefore })
        worldSync({ ...c, push: c.pushBefore }, {}, WORLD_MAP_CMD_ENTER, true, { abyssExit })
        return {}
    })
    on('AbyssChallengeNext', (c) => {
        nextAbyssRoom(c)
        publishAbyssEntry(c)
        return {}
    })
    on('AbyssChallengeRealStart', startAbyssBattle)
    on('AbyssChallenge', (c, r) => {
        const party = c.state.abyssRun ? retireCompletedLevel(c, r) : undefined
        const run = createAbyssRun(c, r)
        if (party) run.return_party = party
        publishAbyssEntry(c, { fresh: run.last_transition !== 'resume' })
        // Native GetCurrentDirectEnterMode reads only SCAbyssData's cached
        // lastChallengeMode; a level-info delta cannot update that field.
        c.pushBefore('SCProtoAbyssData', abyssWireData(abyssDataSnapshot(abyssTables(c.tables), c.state, c.now)))
        return {}
    })
}
