import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('9412 presents a committed 9409 grant once for grid clients and preserves the standalone response', (t) => {
    const f = petModelFixture('playable-notification')
    t.after(() => f.store.close())
    const { protocol, game } = f
    const read = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    f.store.transact(f.session.id, 0, (state) => {
        state.world.map_id = 100
        state.playableFinishes = {
            10108: { play_id: 10108, map_id: 100, score: 0, reward_info: 0 },
            523: { play_id: 523, map_id: 100, score: 3, reward_info: 2 },
        }
    })
    const legacy = f.call('PlayableScoreReward', { play_id: 10108, reward_info: '2' })
    assert.deepEqual(read(legacy, 9409).drop_id, [6001501])
    assert(!legacy.some((p) => p.id === 9412))
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    const claim = () => f.call('PlayableScoreReward', { play_id: 523, reward_info: '6' })
    const before = f.state(),
        packet = game.packet
    game.packet = function (name, ...args) {
        if (name === 'CSProtoPlayableRewardNotify') throw Error('9412 encode failure')
        return packet.call(this, name, ...args)
    }
    try {
        assert.throws(claim, /9412 encode failure/)
    } finally {
        game.packet = packet
    }
    assert.deepEqual(f.state(), before)
    const packets = claim()
    assert.deepEqual(
        packets.filter((p) => [9400, 9409, 9412].includes(p.id)).map((p) => p.id),
        [9400, 9409, 9412],
    )
    const result = read(packets, 9409)
    assert.deepEqual(result.drop_id, [6001201])
    assert.equal(result.rewards.src, 120)
    assert.deepEqual(read(packets, 9412), { ...result, reward_info: '4' })
    assert.equal(f.state().playableFinishes[523].reward_info, 6)
    const after = f.state()
    const repeated = claim()
    assert(!repeated.some((p) => p.id === 9412))
    assert.deepEqual(read(repeated, 9409).rewards.rewards, [])
    assert.deepEqual(f.state().player, after.player)
})
