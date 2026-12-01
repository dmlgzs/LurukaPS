import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { TaskGraphs, makeNode, nodeConditions, conditionValue } from '../src/tasks.js'
import { gridAnchor, validatePlacement } from '../src/home-grid.js'

test('current214001 demonstration requires a new accepted6113 after node acknowledgment and advances through real callbacks', () => {
    const f = achievementFixture('task-cultivated-land-current'),
        { tables, protocol } = f,
        graph = new TaskGraphs(tables).get(214001),
        condition = nodeConditions(graph.nodes.get(20))[0],
        context = { taskId: 214001, nodeId: 20, index: 0 },
        encode = protocol.encode
    const value = () => conditionValue(condition, f.state(), context)
    try {
        assert.equal(condition.__type_TaskConditionBaseData.__type_TaskCondGuidedAchievementsData.achievId, 70001)
        f.store.transact(f.session.id, 0, (state) => {
            // Qualified home/task entry only; no replay of the full side quest.
            state.player.basic_info.lv = 30
            state.tasks = []
            state.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            delete state.pendingTaskScene
            delete state.pendingTaskStorySync
        })
        f.call('EnterHome', { creator_id: f.session.id })
        const fieldType = tables.find('home_fieldtype', 1),
            locates = []
        // Find two legal cells in the current field block; this is fixture
        // placement, not a gameplay variant/threshold matrix.
        for (let x = -60; x <= -28 && locates.length < 2; x += 4) {
            const locate = { block_id: 102, anchor: gridAnchor(x, 10), direction: 0 }
            try {
                validatePlacement(tables, f.state(), fieldType.homeBuildingId, locate)
                locates.push(locate)
            } catch (error) {
                if (!error.code) throw error
            }
        }
        assert.equal(locates.length, 2)
        const request = (index) => ({ field_type: fieldType.id, locate: locates[index] }),
            entry = protocol.byName.get('CSProtoFieldOpen'),
            decode = (packets) => protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload)
        f.store.transact(f.session.id, 0, (state) => {
            state.taskEpochs ??= {}
            state.taskEpochs[214001] = 1
            state.tasks = [
                {
                    task_id: 214001,
                    nodes: [makeNode(graph, 20, state)],
                    finish_nodes: [graph.start],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
        })
        const old = decode(f.call('FieldOpen', request(0)))
        assert.equal(value(), 0, 'a field created before node acknowledgment is not demonstration work')
        f.call('TaskClientBefore', { task_id: 214001, node_id: 20 })
        assert.equal(value(), 0)
        assert.equal(decode(f.call('FieldOpen', request(0))).guid, old.guid)
        assert.equal(value(), 0, 'existing-instance retry has no new work')
        const before = f.state()
        protocol.encode = function (name, data) {
            if (name === entry.rsp) throw Error('task cultivation field response rollback')
            return encode.call(this, name, data)
        }
        assert.throws(() => f.call('FieldOpen', request(1)), /task cultivation field response rollback/)
        protocol.encode = encode
        assert.deepEqual(f.state().home.builds, before.home.builds)
        assert.deepEqual(f.state().home.reclamationProgress, before.home.reclamationProgress)
        assert.deepEqual(f.state().taskCultivationWitnesses, before.taskCultivationWitnesses)
        assert.equal(value(), 0)
        const opened = decode(f.call('FieldOpen', request(1)))
        assert.notEqual(opened.guid, old.guid)
        assert.equal(value(), 1)
        const existingFields = nodeConditions(graph.nodes.get(20))[1]
        assert.equal(existingFields.__type_TaskConditionBaseData.__type_TaskCondGuidedAchievementsData.achievId, 10062)
        assert(
            conditionValue(existingFields, f.state(), { ...context, index: 1 }) < 4,
            'this case proves the new-work exit rather than the existing-four-fields alternative',
        )
        assert.equal(f.state().tasks.find((task) => task.task_id === 214001).nodes[0].node_values[0], 1)
        f.call('TaskClientBefore', { task_id: 214001, node_id: 20 })
        assert.equal(value(), 1, 'repeated acknowledgment retains genuine work')
        f.call('FieldClose', { field_id: opened.guid })
        assert.equal(value(), 1, 'completed work is not current field ownership')
        const nextAttempt = structuredClone(f.state())
        nextAttempt.taskEpochs[214001]++
        assert.equal(conditionValue(condition, nextAttempt, context), 0)
        f.call('TaskClientCondAfter', { task_id: 214001, node_id: 20, indexes: [0] })
        f.call('TaskClientAfter', { task_id: 214001, node_id: 20 })
        const task = f.state().tasks.find((task) => task.task_id === 214001)
        assert(task.finish_nodes.includes(20))
        assert(task.nodes.some((node) => node.node_id === 14))
        f.store.flushPending()
        const saved = JSON.parse(
            f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state,
        )
        assert(saved.tasks.find((task) => task.task_id === 214001).finish_nodes.includes(20))
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
