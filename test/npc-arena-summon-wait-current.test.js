import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('trainer retries resource waits immediately and starts the configured delay only after successful deployment', () => {
    const f = npcArenaFixture('npc-post-summon-wait-current', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        f.ready()
        f.game.rng = () => 0
        f.advance(14990)
        f.call('ControlMapAI', { control_type: 1, status: 2 })
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelPlaySummonActionStart').length, 0)
        assert(f.state().combat.npcDuel.energy[2].points < 100)
        f.advance(20)
        const started = f.tick()
        assert.equal(
            f.decode(started, 'SCProtoKiboDuelPlaySummonActionStart').length,
            1,
            'the first affordable tick must not wait through a freshly sampled failed-attempt cooldown',
        )
        const pending = f.state().combat.npcDuel.npc_summon
        assert(pending)
        f.advance(3300)
        const uuid = f.decode(started, 'SCProtoKiboDuelPlaySummonActionStart')[0].uuid
        assert.equal(uuid, '1657324662872455560')
        const deployed = f.call('KiboDuelPlaySummonActionFinish', { uuid })
        assert.equal(f.decode(deployed, 'SCProtoKiboInFightChange').length, 1)
        assert.equal(f.state().combat.npcDuel.ai_next_at, f.nowMs + 100)
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.npcDuel.energy[2] = { points: 200, at: f.nowMs / 1000 }
        })
        f.advance(80)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelPlaySummonActionStart').length, 0)
        f.advance(f.state().combat.npcDuel.gcd_until[2] - f.nowMs - 1)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelPlaySummonActionStart').length, 0)
        f.advance(20)
        assert.equal(f.decode(f.tick(), 'SCProtoKiboDuelPlaySummonActionStart').length, 1)
    } finally {
        f.close()
    }
})
