import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { activitySubmissionSnapshot } from '../src/activity-submit-items.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { committedPlayer } from './helpers/committed-player.js'

test('30001 publishes all seven current orders, uses the public business-day clock, and submits exactly once with atomic sync', () => {
    const f = petModelFixture('submit-current'),
        row = f.tables.find('game_events', 30001)
    const rows = f.tables.get('game_events_subitem').filter((r) => r.groupId === row.systemId)
    const decode = (packets, id) =>
        f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const view = (packets) => decode(packets, 10400).activitys.find((r) => r.id === row.id).data.submit_item_task
    try {
        assert.equal(rows.length, 7)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables.get('task').map((r) => ({ task_id: r.id, count: 1 }))
            f.game.systemUnlocks.prepare(s)
        })
        const first = view(f.call('EnterGame', { open_id: f.name }, {}))
        assert.deepEqual(
            first.data_list,
            rows.map((r) => ({ id: r.id, state: 1 })),
        )
        assert.equal(first.cur_order, 1)
        assert.equal(first.finish, false)
        // A scheduled fixture tests the exact04:00 CST boundary; current
        // offline public start=0 correctly makes all seven days available.
        const catalog = Object.create(f.game.activities),
            start = Date.UTC(2026, 11, 18, 6) / 1000
        catalog.window = () => ({ start_time: start })
        const refresh = Date.UTC(2026, 11, 18, 20) / 1000
        assert.deepEqual(
            activitySubmissionSnapshot(catalog, {}, row, refresh - 1).data_list.map((r) => r.state),
            [1, 0, 0, 0, 0, 0, 0],
        )
        assert.deepEqual(
            activitySubmissionSnapshot(catalog, {}, row, refresh).data_list.map((r) => r.state),
            [1, 1, 0, 0, 0, 0, 0],
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[row.id].opened = f.game.clock()
        })
        assert.throws(() => f.call('ActivitySubmitItem', { activity_id: row.id, submit_id: 0xffffffff }), {
            code: ErrorCode.ActivitySubmitItemDataError,
        })
        const empty = structuredClone(f.state())
        assert.throws(() => f.call('ActivitySubmitItem', { activity_id: row.id, submit_id: rows[0].id }), {
            code: ErrorCode.ItemNotEnough,
        })
        assert.deepEqual(f.state(), empty)
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(
                f.tables,
                s,
                rows.flatMap((r) => parseRewards(r.subItem)),
            )
        })
        const request = { activity_id: row.id, submit_id: rows[0].id },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value) {
            if (type === f.protocol.byId.get(10400).rsp) throw Error('submission-sync-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('ActivitySubmitItem', request), /submission-sync-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.call('ActivitySubmitItem', request)
        assert.deepEqual(
            decode(packets, 10406).rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            parseRewards(rows[0].reward),
        )
        assert.equal(view(packets).cur_order, 2)
        const paid = structuredClone(f.state().player)
        assert.deepEqual(decode(f.call('ActivitySubmitItem', request), 10406).rewards, [])
        assert.deepEqual(f.state().player, paid)
        // The client can choose any unlocked order, not only the first one.
        for (const r of rows.slice(1).reverse()) f.call('ActivitySubmitItem', { activity_id: row.id, submit_id: r.id })
        const complete = view(f.call('EnterGame', { open_id: f.name }, {}))
        assert.equal(complete.finish, true)
        assert.equal(complete.cur_order, rows.length)
        assert(complete.data_list.every((r) => r.state === 2))
        f.store.flushPending()
        assert.deepEqual(
            committedPlayer(f.store, f.session.id).persisted.activities[row.id].submissions,
            f.state().activities[row.id].submissions,
        )
        assert.deepEqual(view(f.call('EnterGame', { open_id: f.name }, {})), complete)
    } finally {
        f.store.close()
    }
})
