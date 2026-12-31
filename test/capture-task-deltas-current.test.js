import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { taskItemCount } from '../src/task-items.js'
import { taskSnapshot } from '../src/tasks.js'

test('9853 capture merges login task changes and deletions without treating an activity deadline as completion', () => {
    const f = petModelFixture('captured-guide-deltas')
    try {
        const { tables, game, protocol } = f,
            now = game.clock()
        const frames = f.entryPackets.filter((p) => p.id !== 9853)
        const task = (task_id, node_id) => ({
            task_id,
            start_time: now - 100,
            nodes: [{ node_id, client_before: true, client_cond_after: [false], node_values: [0] }],
        })
        const records = [
            { task_id: 106010, count: 1, time: now - 30 },
            { task_id: 106015, count: 1, time: now - 2 },
        ]
        frames.push(
            game.packet(9853, {
                tasks: [task(206036, 3), task(900001, 3)],
                trace_list: [206036],
                task_records: records,
                task_items: [
                    { item_id: 450210, item_num: 1 },
                    { item_id: 450313, item_num: 2 },
                ],
            }),
        )
        frames.push(
            game.packet(9853, {
                tasks: [{ ...task(900001, 11), finish_nodes: [3], reward_nodes: [3] }],
                del_tasks: [206036],
                trace_list: [900001],
                del_trace_list: [206036],
                del_task_records: [106015],
                task_records: [records[0]],
                task_items: [{ item_id: 450210, item_num: 3 }],
                del_task_items: [450313],
            }),
        )
        frames.push(
            game.packet(9853, {
                tasks: [{ task_id: 900001, nodes: [{ node_id: 11, client_before: true, target_waypoint_id: 7 }] }],
            }),
        )
        const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
        const { state } = captureState({ tables, game, capture, openId: 'guide-delta-target', now })
        assert.deepEqual(state.taskRecords, [records[0]])
        assert.equal(state.tasks.length, 1)
        const [active] = state.tasks
        assert.equal(active.task_id, 900001)
        assert.deepEqual(active.finish_nodes, [3])
        assert.deepEqual(active.reward_nodes, [3])
        assert.deepEqual(
            active.nodes.map((n) => n.node_id),
            [11],
        )
        assert.equal(active.nodes[0].target_waypoint_id, 7)
        assert.deepEqual(active.nodes[0].node_values, [0])
        assert.deepEqual(active.nodes[0].client_cond_after, [false])
        assert.equal(active.client_trace, true)
        assert.equal(active.final_time, undefined)
        assert.equal(taskItemCount(state, 450210), 3)
        assert.equal(taskItemCount(state, 450313), 0)
        const packet = game.packet(9853, taskSnapshot(tables, state))
        const wire = protocol.decode(protocol.byId.get(9853).rsp, packet.payload)
        assert.deepEqual(wire.trace_list, [900001])
        assert.deepEqual(wire.tasks[0].extern_params, [1, 60002, 0])
        assert.equal(wire.tasks[0].final_time, game.activities.window(tables.find('game_events', 60002), now).end_time)
        assert.equal(wire.task_items.length, 1)
    } finally {
        f.store.close()
    }
})
