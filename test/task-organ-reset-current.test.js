import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { TaskGraphs, makeNode, refreshTaskProgress } from '../src/tasks.js'
import { registerTasks } from '../src/handlers/tasks.js'

test('current tower task resets the reused organ before rotation and does not reset it again on retry', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        graphs = new TaskGraphs(tables),
        graph = graphs.get(104008),
        state = seedPlayer(tables, 1, 'tower-organ-reset', { mode: 'normal' }),
        handlers = new Map(),
        packets = [],
        objectKey = '6228:1300039'
    registerTasks((name, fn) => handlers.set(name, fn), tables)
    Object.assign(state.world, { map_id: 6228, area_id: 0 })
    state.worldObjects = {
        [objectKey]: {
            obj_id: 1300039,
            active: true,
            complete: true,
            state_data: { step: 0, complete: false },
            claims: { complete: true },
            time: 100,
        },
    }
    state.tasks = [
        {
            task_id: 104008,
            nodes: [makeNode(graph, 4, state)],
            finish_nodes: [2],
            reward_nodes: [],
            start_time: 200,
        },
    ]
    const node = state.tasks[0].nodes[0],
        request = { task_id: 104008, node_id: 4 },
        push = (name, data) => {
            const entry = protocol.byName.get(name)
            packets.push({ name, data: protocol.decode(entry.rsp, protocol.encode(entry.rsp, data)) })
        },
        c = { state, tables, id: 1, now: 201, push, pushBefore: push }
    assert.deepEqual(node.node_values, [0], 'previous task completion must not pre-complete a pending reset')
    refreshTaskProgress(tables, state)
    assert.deepEqual(node.node_values, [0])
    handlers.get('TaskClientBefore')(c, request)
    assert.equal(state.worldObjects[objectKey].complete, false)
    assert.deepEqual(state.worldObjects[objectKey].state_data, { step: 0, complete: false })
    assert.deepEqual(state.worldObjects[objectKey].claims, { complete: true }, 'paid rewards remain paid')
    assert.deepEqual(
        packets.map((p) => p.name),
        ['CSProtoWorldMapSync', 'CSProtoTaskSync'],
    )
    assert.equal(packets[0].data.cmd, 2, 'incremental object state, no scene rebuild')
    assert.equal(packets[0].data.map_info.objs[0].complete, false)
    assert.deepEqual(packets[1].data.tasks.find((t) => t.task_id === 104008).nodes[0].node_values, [0])
    assert.throws(
        () => handlers.get('TaskClientCondAfter')(c, { ...request, indexes: [0] }),
        /Server task condition not complete/,
    )
    assert.deepEqual(state.tasks[0].finish_nodes, [2], 'escape stage cannot begin before rotation completion')

    // Model the real WorldObjInteract completion callback, not the rotation animation.
    state.worldObjects[objectKey].complete = true
    packets.length = 0
    handlers.get('TaskClientBefore')(c, request)
    assert.equal(state.worldObjects[objectKey].complete, true, 'duplicate Before cannot erase a new completion')
    assert.deepEqual(
        packets.map((p) => p.name),
        ['CSProtoTaskSync'],
    )
    handlers.get('TaskClientCondAfter')(c, { ...request, indexes: [0] })
    handlers.get('TaskClientAfter')(c, request)
    assert(state.tasks[0].finish_nodes.includes(4))
    assert.equal(state.tasks[0].nodes[0].node_id, 5)
    assert.equal(state.playableRuns?.[62046], undefined, 'playable is left for the native client start flow')
})
