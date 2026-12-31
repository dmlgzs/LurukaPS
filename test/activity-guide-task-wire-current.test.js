import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { OpeningSettings } from '../src/opening-settings.js'
import { TaskGraphs } from '../src/tasks.js'

test('9853 guide tasks follow 10400 on unlock, node sync, reschedule and login without recording completion', () => {
    const f = petModelFixture('activity-guide-wire')
    try {
        const { game, protocol, tables } = f
        const now = game.clock(),
            settings = new OpeningSettings(f.store.db, tables)
        const window = (id, ends_at) =>
            settings.save('activity', id, { enabled: true, starts_at: now - 60, ends_at, revision: 1 })
        window(60002, now + 2222)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.taskRecords.push(...[106013, 106015].map((task_id) => ({ task_id, count: 1, time: 1 })))
            s.player.basic_info.lv = 30
        })
        const session = {}
        const login = (peer) => f.call('EnterGame', { open_id: f.name }, peer)
        const read = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
        function check(packets, id, expected) {
            const activity = packets.find((p) => p.id === 10400 && read(p).confs?.some((x) => x.activity_id === id))
            const taskId = tables.find('game_events', id).guideTaskId
            const taskFrame = packets.find((p) => p.id === 9853 && read(p).tasks?.some((x) => x.task_id === taskId))
            assert(taskFrame)
            const task = read(taskFrame).tasks.find((x) => x.task_id === taskId)
            assert.deepEqual(task.extern_params, [1, id, 0])
            if (expected === undefined) {
                assert(activity && packets.indexOf(activity) < packets.indexOf(taskFrame))
                expected = read(activity).confs.find((x) => x.activity_id === id).end_time
            }
            assert.equal(task.final_time, expected)
            const saved = f.state().tasks.find((x) => x.task_id === taskId)
            assert.equal(saved.final_time, undefined)
            assert.equal(saved.extern_params, undefined)
            return task
        }
        check(login(session), 30001)
        const open = f.call('ActivityConditionOpen', { u32: 60002 }, session)
        const task = check(open, 60002)
        assert.equal(task.final_time, now + 2222)
        assert.equal(task.task_id, 900001)
        const before = f.call('TaskClientBefore', { task_id: task.task_id, node_id: task.nodes[0].node_id }, session)
        assert.equal(check(before, 60002, now + 2222).nodes[0].client_before, true)
        window(60002, now + 3333)
        assert.equal(check(game.refreshOpenings(session), 60002).final_time, now + 3333)
        assert.equal(check(login({}), 60002).final_time, now + 3333)
    } finally {
        f.store.close()
    }
})

test('9853 never sends the server end-node receipt as a dungeon task expiry', () => {
    const f = petModelFixture('task-final-receipt')
    try {
        const id = 900002,
            graph = new TaskGraphs(f.tables).get(id)
        const task = { task_id: id, nodes: [{ node_id: graph.end }], final_time: f.game.clock() }
        const packet = f.game.packet('CSProtoTaskSync', { tasks: [task] })
        const [wire] = f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).tasks
        assert.equal(wire.final_time, undefined)
        assert.deepEqual(wire.extern_params, [])
        assert.equal(task.final_time, f.game.clock())
    } finally {
        f.store.close()
    }
})
