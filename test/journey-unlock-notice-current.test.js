import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'
import { journeySnapshot } from '../src/journey.js'

test('9852 publishes new journey task 70016 once before 11880 and rolls back a failed 9866', () => {
    const name = 'journey-open-current'
    const f = achievementFixture(name, ':memory:', { storeOptions: { layoutVersion: 5 } })
    const graph = new TaskGraphs(f.tables).get(108016)
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const finish = () => f.call('TaskFinish', { u32: 108016 })
    try {
        // 20261215214826: terminal 9853 at line1663, followed by 9852,
        // 9866 [70016] and 11880. No main story playback in this fixture.
        assert.equal(read(f.entryPackets, 9866).length, 0)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            const task = acceptTask(graph, s, f.game.clock(), [graph.end])
            task.finish_nodes = [38, 39, 40, 41, 42]
            s.journey.tasks[20000] = { complete: true, claimed: true }
            s.journey.claimRevision++
            const prior = journeySnapshot(f.tables, s, f.game.clock())
            assert.equal(prior.journey_task.find((x) => x.task_id === 70016).task_is_unlock, false)
        })
        // Trigger 17 admits 213002 on this checkpoint. It is already in
        // the official task list at line 76, before finishing 108016.
        const triggered = f.call('TaskClientTrace', { task_id: 108016, is_trace: true })
        assert(f.state().tasks.some((t) => t.task_id === 213002))
        assert.deepEqual(read(triggered, 9866), [{ sub_type: [40003] }])
        const prior = structuredClone(f.state().journey),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(9866).rsp) throw Error('9866 rollback')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(finish, /9866 rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state().journey, prior)
        assert(f.state().tasks.some((t) => t.task_id === 108016))
        const packets = finish()
        assert.deepEqual(read(packets, 9866), [{ sub_type: [70016] }])
        assert(packets.findIndex((p) => p.id === 9866) < packets.findIndex((p) => p.id === 11880))
        const task = read(packets, 11880)
            .at(-1)
            .journey_task.find((x) => x.task_id === 70016)
        assert.equal(task.task_is_unlock, true)
        assert.deepEqual(read(finish(), 9866), [])
        const login = f.protocol.byName.get('CSProtoEnterGame')
        const reentry = f.game.dispatch(
            {},
            { id: login.id, seq: 1, payload: f.protocol.encode(login.req, { open_id: name }) },
        )
        assert.deepEqual(read(reentry, 9866), [])
        assert(read(reentry, 11880)[0].journey_task.some((t) => t.task_id === 70016 && t.task_is_unlock))
    } finally {
        f.store.close()
    }
})
