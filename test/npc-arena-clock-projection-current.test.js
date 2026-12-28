import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaClockSnapshot, npcArenaDeadlineSeconds } from '../src/npc-kibo-campaign-clock.js'
import { shiftArenaSimulationClocks } from '../src/npc-kibo-simulation-clocks.js'

test('campaign wire clock remains continuous through a movie and overlapping pause checkpoints', () => {
    const initial = { map_id: 1052, duel_id: 501, end_at: 390, clock_total_paused_ms: 2000 }
    const c = {
        now: 100,
        state: {
            world: { map_id: 1052 },
            multiCampaign: { duel_id: 501, arena_status: 4 },
            combat: { npcDuel: initial },
        },
    }
    const reading = () => BigInt(npcArenaClockSnapshot(c).now_ms)
    const deadline = () => npcArenaDeadlineSeconds(c, c.state.combat.npcDuel.end_at)
    assert.equal(reading(), 98000n, 'client Advance uses nowMs directly; totalPausedMs is not automatically subtracted')
    assert.equal(deadline(), '388')
    c.state.combat.npcDuel = {
        ...initial,
        summon_perform: { paused: true, pause_started_ms: 100500 },
        pause: { server_at: 100 },
    }
    c.now = 101.5
    assert.equal(reading(), 98000n)
    c.state.combat.npcDuel = {
        ...c.state.combat.npcDuel,
        ...shiftArenaSimulationClocks(c.state.combat.npcDuel, 1500),
        clock_total_paused_ms: 3500,
        clock_pause_checkpoint_ms: 101500,
        pause: undefined,
    }
    c.now = 102.5
    assert.equal(reading(), 98000n, 'closing one pause source cannot jump the wire clock')
    assert.equal(deadline(), '388')
    c.state.combat.npcDuel = {
        ...c.state.combat.npcDuel,
        ...shiftArenaSimulationClocks(c.state.combat.npcDuel, 1000),
        clock_total_paused_ms: 4500,
        clock_pause_checkpoint_ms: undefined,
        summon_perform: undefined,
    }
    assert.equal(reading(), 98000n, 'release publishes the same logical instant before resuming time')
    assert.equal(deadline(), '388')
    assert.equal(Number(deadline()) - Math.floor(Number(reading()) / 1000), 290)
    assert.equal(
        Math.ceil(c.state.combat.npcDuel.end_at) - Math.floor(c.now),
        291,
        'the old translated wire pair gained a second under the current client floor/ceil rules',
    )
    c.now = 102.62
    assert.equal(reading(), 98120n)
    assert.equal(initial.end_at, 390)
})
