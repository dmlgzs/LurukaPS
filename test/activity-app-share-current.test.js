import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { capturedActivityClaims } from '../src/activity-app-share.js'

const event = {
    id: 14001,
    type: 140,
    systemId: 14001,
    eventShare: 1,
    eventShareDrop: 640000,
    condition: '12045#106010#78',
    show: 1,
}
test('10432 pays only the configured activity drop once and publishes both claim indicators before the reply', (t) => {
    const f = achievementFixture('event-share-current', ':memory:', {
        prepareTables(tables) {
            tables.cache.set('game_events', [...tables.get('game_events').filter((r) => r.id !== event.id), event])
        },
    })
    t.after(() => f.store.close())
    const claim = () => f.call('ActivityRewardAppShare', { u32: event.id })
    const generic = () => f.call('ActivityReward', { activity_id: event.id, reward_id_list: [event.eventShareDrop] })
    const decode = (frames, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    const money = () => f.state().player.basic_info.diamond
    assert.throws(claim, { code: ErrorCode.ActivityNotOpen })
    f.store.transact(f.session.id, 0, (s) => {
        s.taskRecords = [...(s.taskRecords ?? []), { task_id: 106010, count: 1, time: 1799999000 }]
        f.game.systemUnlocks.prepare(s)
    })
    assert.throws(generic, { code: ErrorCode.ActivityRewardStateError })
    const before = money()
    const encode = f.protocol.encode
    f.protocol.encode = function (name, ...args) {
        if (name.replace(/^cs\./, '') === 'Rewards') throw Error('share response encode')
        return encode.call(this, name, ...args)
    }
    try {
        assert.throws(claim, /share response encode/)
    } finally {
        f.protocol.encode = encode
    }
    assert.equal(money(), before)
    const frames = claim()
    assert.ok(frames.findIndex((p) => p.id === 10400) < frames.findIndex((p) => p.id === 10432))
    const activity = decode(frames, 10400).activitys.find((r) => r.id === event.id)
    assert.equal(activity.app_share_reward_fetched, 1)
    assert.equal(activity.rewards.find((r) => r.id === event.eventShareDrop).state, 2)
    assert.deepEqual(
        decode(frames, 10432).rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
        [[10, 1, 30]],
    )
    assert.equal(money(), before + 30)
    assert.deepEqual(decode(claim(), 10432).rewards, [])
    assert.deepEqual(decode(generic(), 10405).rewards, [])
    assert.equal(money(), before + 30)
    assert.equal(f.state().firstShareReward, undefined)
})

test('10400 imported share receipt survives partial updates without replaying the payout', () => {
    const claims = capturedActivityClaims(event, { app_share_reward_fetched: 1 })
    assert.deepEqual(claims, [640000])
    assert.deepEqual(capturedActivityClaims(event, { rewards: [] }, { claims }), claims)
    assert.deepEqual(
        capturedActivityClaims(event, { rewards: [{ id: 640000, state: 2 }], app_share_reward_fetched: 1 }),
        claims,
    )
    assert.deepEqual(capturedActivityClaims({ type: 3 }, { app_share_reward_fetched: 1 }), [])
})
