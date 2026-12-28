import { markArenaScoreMembership } from '../src/npc-kibo-score.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('10786 at the terminal score boundary cannot pause the ending story and leaves settlement to the normal tick', () => {
    const f = npc501Fixture('duel-terminal-pause-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        // Bound the fixture to the final passive score interval. No invented
        // death or client finish request is used as completion proof.
        f.store.transact(f.session.id, 0, (state) => {
            const run = state.combat.npcDuel
            run.scores[2] = 1
            for (const uuid of Object.keys(run.in_fight)) if (run.actors[uuid].camp === 2) delete run.in_fight[uuid]
            markArenaScoreMembership({ state, now: f.nowMs / 1000 })
        })
        f.advance(1120)
        const before = structuredClone(f.state()),
            sql = f.sql()
        assert.throws(
            () => f.call('GamePause', { operate: true, game_time: String(f.nowMs) }),
            (error) => error.code === ErrorCode.PlayerPauseErr,
        )
        assert.deepEqual(
            f.state(),
            before,
            'rejected pause does not partially settle, grant, or alter score watermarks',
        )
        assert.deepEqual(f.sql(), sql)
        assert.equal(f.state().combat.npcDuel.result, undefined)
        assert.equal(f.state().combat.npcDuel.pause, undefined)
        assert.notEqual(f.state().world.pause?.operate, true)
        const packets = f.tick(),
            run = f.state().combat.npcDuel
        assert.equal(run.result.result, 1)
        assert.equal(run.result.reason, 1)
        assert.equal(f.state().multiCampaign.arena_status, 7)
        assert.deepEqual(
            f.decode(packets, 'SCProtoKiboDuelArenaInfoSync').map((p) => p.status),
            [5, 6, 7],
        )
        assert.equal(run.pause, undefined)
        assert.notEqual(f.state().world.pause?.operate, true)
        const receipt = structuredClone(run.reward_receipt)
        f.advance(Math.ceil(run.exit_at * 1000) - f.nowMs)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelArenaInfoSync').length, 0)
        assert.deepEqual(f.state().combat.npcDuel.reward_receipt, receipt)
    } finally {
        f.close()
    }
})
