import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { makeNode, TaskGraphs } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'

function activityPackets(f, packets) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const unlock = packets.findIndex((p) => p.id === 10600 && decode(p).unlock_id.includes(34))
    const directory = packets.findIndex((p) => p.id === 10400)
    const day = packets.findIndex((p) => p.id === 10772)
    assert(unlock >= 0 && unlock < directory && directory < day)
    assert.equal(packets.filter((p) => p.id === 10400).length, 1)
    assert.equal(packets.filter((p) => p.id === 10772).length, 1)
    const cards = decode(packets[directory]).activitys
    assert(cards.some((card) => card.id === 70001))
    assert.equal(cards.find((card) => card.id === 2002).data.version_sign.count, 1)
    assert.equal(decode(packets[day]).unlock_day, 1)
    return cards
}

test('10600 opens activity cards and the seven-day page on the actual 106010 step 78 completion', () => {
    const f = petModelFixture('activity-open-delivery')
    try {
        const { tables, game, protocol } = f
        game.syncOptimization = true
        f.store.transact(f.session.id, 0, (s) => {
            // Only the state before the confirmed NPC callback, no unlocked system or reward.
            const node = makeNode(new TaskGraphs(tables).get(106010), 78, s)
            s.tasks = [
                {
                    task_id: 106010,
                    nodes: [{ ...node, client_before: true, client_cond_after: [true], node_values: [1] }],
                    finish_nodes: [74],
                    reward_nodes: [],
                    start_time: 1,
                },
            ]
            s.taskEvents = { ...s.taskEvents, [deliveryKey(s, 106010, 78, 0)]: 1 }
            s.player.basic_info.lv = 20
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10045)))
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
        })
        const complete = () => f.call('TaskClientAfter', { task_id: 106010, node_id: 78 })
        const before = f.state(),
            encode = protocol.encode
        assert(before.player.basic_info.lock_system.includes(34))
        try {
            protocol.encode = function (type, ...args) {
                if (type === protocol.byId.get(10772).rsp) throw Error('new activity day codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(complete, /new activity day codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const cards = activityPackets(f, complete())
        assert(!cards.some((card) => card.id === 60002))
        assert(!f.state().player.basic_info.lock_system.includes(34))
        assert.equal(f.state().activities[70001].opened, game.clock())
        assert(!complete().some((p) => p.id === 10600 || p.id === 10772))
        const claim = () => f.call('ActivityVersionSign', { u32: 2002 })
        claim()
        const paid = f.state().activities[2002].versionSign
        assert.equal(paid.reward_count, 1)
        claim()
        assert.deepEqual(f.state().activities[2002].versionSign, paid)
    } finally {
        f.store.close()
    }
})

test('activity unlock on a day-boundary tick publishes eligible guides and invitations after the calendar only once', () => {
    const f = petModelFixture('activity-open-tick')
    try {
        const now = f.game.clock()
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [106010, 106013, 102035].map((task_id) => ({ task_id, count: 1, time: now }))
        })
        f.game.clock = () => now + 86400
        const tick = () => f.game.tick(f.session.id, f.session)
        const packets = tick()
        const cards = activityPackets(f, packets)
        assert(cards.some((card) => card.id === 60002))
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const guide = packets.findIndex((p) => p.id === 9853 && decode(p).tasks.some((task) => task.task_id === 900001))
        const invite = packets.findIndex(
            (p) =>
                p.id === 9970 &&
                decode(p)
                    .mail_tab.flatMap((t) => t.contents)
                    .some((row) => row.mail_id === 30301),
        )
        const directory = packets.findIndex((p) => p.id === 10400)
        assert(guide > directory && invite > directory)
        assert.equal(f.state().tasks.filter((row) => row.task_id === 900001).length, 1)
        assert(!tick().some((p) => [10400, 10772, 9970, 10600].includes(p.id)))
    } finally {
        f.store.close()
    }
})
