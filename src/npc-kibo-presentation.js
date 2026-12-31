import { publishArenaPicks } from './npc-kibo-card.js'
import { ErrorCode } from './error-codes.js'
import { arenaContext, arenaMillis } from './npc-kibo-time.js'
import { publishNpcArenaClock, npcArenaClockPauseTotal, npcArenaDeadlineSeconds } from './npc-kibo-campaign-clock.js'
import { arenaScoreOutcome } from './npc-kibo-outcome-time.js'
import fs from 'node:fs'
import { ensure } from './handlers/common.js'

const config = JSON.parse(fs.readFileSync(new URL('../configs/npc-arena-presentation.json', import.meta.url), 'utf8'))

export function npcArenaPresentation(tables, duelId) {
    const duel = tables.find('kibo_duel', duelId)
    const map = tables.find('kibo_duel_map', duel.mapId)
    const storyId = Number(map.KiboEnterStoryID)
    const story = tables.find('story', storyId),
        timing = config.stories[storyId]
    ensure(
        story && timing && timing.timeline_seconds > 0,
        'Arena entry presentation configuration unavailable',
        ErrorCode.GameConfig,
    )
    // The server controls the FIRST story window. The extracted Timeline also
    // contains a long held final camera shot; its container length is not the
    // stage duration. StoryStage.OnExit handles ending that presentation.
    // Keep the extracted asset metadata as evidence, not as an extra timer.
    const seconds = Number(tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_FIRST_TIME')?.value)
    ensure(
        Number.isInteger(seconds) && seconds > timing.client_delay_seconds,
        'Arena entry stage duration configuration unavailable',
        ErrorCode.GameConfig,
    )
    return { storyId, seconds }
}

export function publishNpcArenaPresentation(c) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel
    publishNpcArenaClock(c)
    c.pushBefore('SCProtoKiboDuelArenaStingerInfoSync', { stage: 2, end_time: String(Math.ceil(run.intro_until)) })
    c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
        status: 6,
        status_endtime: String(Math.ceil(run.intro_until)),
        enter_type: 0,
    })
}

export function beginNpcArenaPresentation(c, replay = false) {
    c = arenaContext(c)
    const { pause: selectionPause, ...run } = c.state.combat.npcDuel
    const { storyId, seconds } = npcArenaPresentation(c.tables, run.duel_id)
    // Confirming a guide-paused FIRST ends that selection clock. Do not carry
    // its freeze into the unscaled story window or shift the movie on resume.
    if (replay)
        c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
            status: 3,
            status_endtime: npcArenaDeadlineSeconds(c, c.now),
            enter_type: 0,
        })
    c.state.combat.npcDuel = {
        ...run,
        clock_total_paused_ms: npcArenaClockPauseTotal({ ...run, pause: selectionPause }, arenaMillis(c)),
        intro_story_id: storyId,
        intro_started_at: c.now,
        intro_until: c.now + seconds,
    }
    c.state.multiCampaign.arena_status = 6
    c.pushBefore('SCProtoKiboDuelArenaFirstConfirmInfoSync', {
        confirm_infos: [
            { player_id: c.id, isConfirm: true },
            { player_id: run.npc_id, isConfirm: true },
        ],
    })
    // Send the confirmed pair after the masked11813 ACK and before stage2.
    const output = replay ? c : { ...c, pushBefore: c.push }
    if (!replay) publishArenaPicks(output, true)
    publishNpcArenaPresentation(output)
}

export function beginNpcArenaSettlement(c) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel
    ensure(run.result && c.state.multiCampaign.arena_status === 5, 'Arena result is not ready')
    // Passive exhaustion and PLAYER_QUIT have no terminal kill camera.
    // Official sync still publishes stage3, then EXIT in the same batch.
    const seconds =
        run.result.reason === 3 || arenaScoreOutcome(run)?.source === 'passive'
            ? 0
            : Number(c.tables.get('game').find((row) => row.title === 'KIBO_DUEL_ARENA_MODE_SETTLEMENT_DELAY')?.value)
    ensure(
        Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 0x7fffffff,
        'Arena settlement presentation duration unavailable',
        ErrorCode.GameConfig,
    )
    c.state.combat.npcDuel = { ...run, exit_at: c.now + seconds, settlement_instant: seconds === 0 }
    c.state.multiCampaign.arena_status = 6
    publishNpcArenaSettlement(c)
    if (seconds === 0) finishNpcArenaSettlement(c)
}

export function publishNpcArenaSettlement(c) {
    const run = c.state.combat.npcDuel
    publishNpcArenaClock(c)
    c.pushBefore('SCProtoKiboDuelArenaStingerInfoSync', {
        stage: 3,
        end_time: String(run.settlement_instant ? Math.floor(run.exit_at) : Math.ceil(run.exit_at)),
    })
    c.pushBefore('SCProtoKiboDuelArenaInfoSync', {
        status: 6,
        ...run.result_stage,
        status_endtime: run.settlement_instant ? '0' : String(Math.ceil(run.exit_at)),
        enter_type: 0,
    })
}

export function finishNpcArenaSettlement(c) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel
    if (!run?.result || c.state.multiCampaign?.arena_status !== 6 || !(c.now >= run.exit_at)) return
    c.state.multiCampaign.arena_status = 7
    c.pushBefore('SCProtoKiboDuelArenaResultInfoSync', run.result)
    c.pushBefore('SCProtoKiboDuelArenaInfoSync', { status: 7, status_endtime: '0', enter_type: 0, ...run.result_stage })
}
