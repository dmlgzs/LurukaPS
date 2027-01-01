import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('9404 auto rewards share claim bits with 9409 and only notify after a successful grid request', (t) => {
    const f = petModelFixture('playable-auto-reward')
    t.after(() => f.store.close())
    const { protocol, game } = f
    const playId = 10146
    const finish = () => f.call('PlayableFinish', { playId, score: 0 })
    const read = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    f.store.transact(f.session.id, 0, (state) => {
        state.world.map_id = 100
        state.playableRuns = Object.fromEntries(
            [playId, 10147, 10148].map((id) => [
                id,
                {
                    play_id: id,
                    map_id: 100,
                    status: 2,
                    finish_step: 10,
                    sub_datas: [],
                    time: 1800000000,
                    prior_reward_info: id === 10148 ? 2 : 0,
                },
            ]),
        )
    })
    assert.throws(() => f.call('ClientQueryGridObjs', { obj_indexs: [] }))
    assert(!f.call('PlayableFinish', { playId: 10147 }).some((p) => p.id === 9412))
    assert.equal(f.state().playableFinishes[10147].reward_info, 0)
    f.call('ClientQueryGridObjs', { obj_indexs: [{}] })
    const original = f.state(),
        packet = game.packet
    game.packet = function (name, ...args) {
        if (name === 'CSProtoPlayableRewardNotify') throw Error('auto notify rollback')
        return packet.call(this, name, ...args)
    }
    try {
        assert.throws(finish, /auto notify rollback/)
    } finally {
        game.packet = packet
    }
    assert.deepEqual(f.state(), original)
    const frames = finish()
    assert.deepEqual(
        frames.filter((p) => [9400, 9404, 9412].includes(p.id)).map((p) => p.id),
        [9400, 9404, 9412],
    )
    const notify = read(frames, 9412)
    assert.deepEqual(notify.drop_id, [6001501])
    assert.equal(notify.reward_info, '2')
    assert.equal(notify.rewards.src, 120)
    assert(notify.rewards.rewards.length > 0)
    assert.equal(f.state().playableScoreClaims[playId], 2)
    assert.equal(String(read(frames, 9400).finish.find((x) => x.play_id === playId).reward_info), '2')
    const after = f.state().player
    assert(!finish().some((p) => p.id === 9412))
    const retry = f.call('PlayableScoreReward', { play_id: playId, reward_info: '2' })
    assert(!retry.some((p) => p.id === 9412))
    assert.deepEqual(read(retry, 9409).rewards.rewards, [])
    assert(!f.call('PlayableFinish', { playId: 10148 }).some((p) => p.id === 9412))
    assert.deepEqual(f.state().player, after)
})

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
