import test from 'node:test'
import assert from 'node:assert/strict'
import { Protocol } from '../src/protocol.js'
import { configuration } from '../src/config.js'
import { arenaActionMillis, arenaSimulationMillis, arenaEffectiveEndSeconds } from '../src/npc-kibo-time.js'
import { npcArenaClockSnapshot, npcArenaClockPauseTotal } from '../src/npc-kibo-campaign-clock.js'
import { shiftArenaSimulationClocks } from '../src/npc-kibo-simulation-clocks.js'
import { arenaOutcomeTime } from '../src/npc-kibo-outcome-time.js'

const protocol = new Protocol(configuration().base)
function context(run, now) {
    return {
        now,
        state: { world: { map_id: 1052 }, multiCampaign: { duel_id: 501, arena_status: 4 }, combat: { npcDuel: run } },
    }
}

test('9205 performance freeze leaves the deployment clock live and shifts only entity/campaign deadlines', () => {
    const run = {
        map_id: 1052,
        duel_id: 501,
        regular_started_at: 90,
        action_started_at: 90,
        end_at: 390,
        score_at: 100,
        summon_perform: { paused: true, pause_started_ms: 100000 },
        energy: { 1: { at: 100 } },
        gcd_until: { 1: 101000 },
        pet_ai: { pet: { ready_at: 100000, cooldowns: { skill: 102000 } } },
        pet_sp: { pet: { at: 100000, lock_until: 104000 } },
        in_fight: { pet: { entered_at: 99 } },
    }
    const c = context(run, 101.25),
        before = structuredClone(run)
    assert.equal(arenaActionMillis(c), 101250)
    assert.equal(arenaSimulationMillis(c), 100000)
    assert.equal(arenaEffectiveEndSeconds(c), 391.25)
    const sync = npcArenaClockSnapshot(c),
        schema = protocol.byId.get(9205).rsp
    assert.equal(protocol.decode(schema, protocol.encode(schema, sync)).paused, true)
    assert.equal(sync.now_ms, '100000')
    assert.equal(npcArenaClockPauseTotal(run, 101250), 1250)
    const resumed = { ...run, ...shiftArenaSimulationClocks(run, 1250) }
    assert.equal(resumed.regular_started_at, 91.25)
    assert.equal(resumed.end_at, 391.25)
    assert.equal(resumed.pet_ai.pet.cooldowns.skill, 103250)
    assert.equal(resumed.pet_sp.pet.at, 101250)
    assert.equal(resumed.in_fight.pet.entered_at, 100.25)
    assert.equal(resumed.action_started_at, 90)
    assert.equal(resumed.energy[1].at, 100)
    assert.equal(resumed.gcd_until[1], 101000)
    const terminal = { ...run, scoreOutcome: { atMs: 100000, source: 'death' } }
    assert.equal(shiftArenaSimulationClocks(terminal, 1250).scoreOutcome.atMs, 101250)
    assert.equal(terminal.scoreOutcome.atMs, 100000)
    assert.deepEqual(run, before)
})

test('overlapping world/render pause checkpoints count the union once and preserve the world action freeze', () => {
    const run = {
        map_id: 1052,
        duel_id: 501,
        end_at: 400,
        pause: { server_at: 100 },
        summon_perform: { paused: true, pause_started_ms: 100500 },
        clock_total_paused_ms: 20,
    }
    const c = context(run, 102)
    assert.equal(arenaActionMillis(c), 100000)
    assert.equal(npcArenaClockPauseTotal(run, 102000), 2020)
    const checkpoint = {
        ...run,
        clock_total_paused_ms: 2020,
        clock_pause_checkpoint_ms: 102000,
        ...shiftArenaSimulationClocks(run, 2000),
        summon_perform: undefined,
    }
    const remaining = context(checkpoint, 103)
    assert.equal(arenaSimulationMillis(remaining), 102000)
    assert.equal(arenaActionMillis(remaining), 100000)
    assert.equal(arenaOutcomeTime(remaining, { reason: 3 }).atMs, 102000)
    assert.equal(npcArenaClockPauseTotal(checkpoint, 103000), 3020)
    assert.equal(arenaEffectiveEndSeconds(remaining), 403)
    const worldReleased = { ...checkpoint, pause: undefined, summon_perform: run.summon_perform }
    assert.equal(arenaSimulationMillis(context(worldReleased, 103)), 102000)
    assert.equal(arenaActionMillis(context(worldReleased, 103)), 103000)
})
