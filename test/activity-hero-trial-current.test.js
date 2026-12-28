import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('10400 offers direct hero trial claim only for a prior matching course and 10405 settles it once', () => {
    const f = petModelFixture('prior-hero-course')
    const session = {}
    const login = () => f.call('EnterGame', { open_id: f.name }, session)
    const read = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const reward = (packets, id) =>
        read(packets, 10400)
            .activitys.flatMap((a) => a.rewards)
            .find((r) => r.id === id)
    const claim = (id) => f.call('ActivityReward', { activity_id: 110001, reward_id_list: [id] }, session)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            s.teachingRecords = [308]
        })
        const opened = login()
        assert.deepEqual(read(opened, 11001).u32s, [308])
        assert.deepEqual(reward(opened, 1100011), { id: 1100011, val: 1, state: 1, flag: 1 })
        assert.equal(reward(opened, 1100012).state, 0)
        assert.equal(reward(opened, 1100021).state, 0)
        assert.throws(() => claim(1100012), { code: ErrorCode.ActivityRewardStateError })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(10405).rsp) throw Error('direct-trial-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => claim(1100011), /direct-trial-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const paid = claim(1100011)
        assert.deepEqual(
            read(paid, 10405).rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [
                [10, 1, 20],
                [3, 400001, 2],
                [10, 2, 2000],
            ],
        )
        assert.deepEqual(reward(paid, 1100011), { id: 1100011, val: 1, state: 2, flag: 0 })
        assert.deepEqual(
            read(paid, 10400).activitys.map((r) => r.id),
            [110001],
        )
        assert.deepEqual(f.state().activityTeachingRecords, before.activityTeachingRecords)
        assert.deepEqual(read(claim(1100011), 10405).rewards, [])
        const again = f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(reward(again, 1100011), reward(paid, 1100011))
    } finally {
        f.store.close()
    }
})
