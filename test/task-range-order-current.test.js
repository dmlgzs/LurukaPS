import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, nodeConditions } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'

test('current500017 range joins report, accepted hero entry and Before in either order without remote credit or movement-fork leaks', () => {
    checkRange(4)
})
test('v5 destination movement batches its readiness but commits real task progress before replying', () => {
    checkRange(5)
})
function checkRange(layoutVersion) {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base)
    const store = new Store(':memory:', { layoutVersion }),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    const graph = new TaskGraphs(tables).get(500017)
    let sequence = 1
    const call = (name, request = {}, who = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(who, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
            .map((packet) => ({
                id: packet.id,
                data: protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
            }))
    }
    const state = () => store.load(session.id).state
    const database = () => store.db.prepare('SELECT state, revision FROM players WHERE account_id=?').get(session.id)
    const task = () => state().tasks.find((row) => row.task_id === 500017)
    const key = (node) => deliveryKey(state(), 500017, node, 0)
    const data = (node) =>
        nodeConditions(graph.nodes.get(node))[0].__type_TaskConditionBaseData.__type_TaskCondRangeTriggerData
    const point = (node) =>
        Object.fromEntries(['x', 'y', 'z'].map((axis) => [axis, Math.round(data(node).position[axis] * 100)]))
    const report = (node) => call('ClientBehaviourRecord', { key: 2519, args: [0, 500017, node, 0, 1] })
    const move = (pos, uuid) => {
        const manager = state().player.group_mgrs.find((row) => row.type === 1)
        const control = manager.groups.find((row) => row.id === manager.cur_group).control
        return call('StateUpdate', {
            move_msg: { map_id: 6227, move: [{ uuid: uuid ?? control, info: { pos, angle: 0 } }] },
        })
    }
    const failSync = (fn) => {
        const before = structuredClone(state()),
            sqlBefore = database(),
            encode = protocol.encode
        protocol.encode = function (name, value) {
            if (name === protocol.byName.get('CSProtoTaskSync').rsp) throw Error('range-order-codec')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(fn, /range-order-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before, 'all borrowed movement state and pending range signals roll back together')
        assert.deepEqual(database(), sqlBefore, 'failed Store-stage encoding does not commit a player row')
    }
    try {
        call('EnterGame', { open_id: 'current-range-order' })
        store.transact(session.id, 0, (s) => {
            s.world.map_id = 6227
            s.world.pos = { x: 13425, y: 2, z: 11952 }
            s.player.basic_info.lv = 30
            s.taskEpochs ??= {}
            s.taskEpochs[500017] = 1
            s.tasks = [
                {
                    task_id: 500017,
                    nodes: [makeNode(graph, 14, s)],
                    finish_nodes: [1, 3],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
        })
        call('TaskClientBefore', { task_id: 500017, node_id: 14 })
        if (layoutVersion === 5) {
            store.transact(session.id, 0, (s) => {
                s.world.scene_transition = { from_map_id: 100, to_map_id: 6227, started_at: 1800000000 }
            })
            const before = database()
            move({ x: 13425, y: 2, z: 11952 })
            assert(!state().world.scene_transition)
            assert.deepEqual(database(), before)
        }
        report(14)
        assert.equal(state().taskEvents?.[key(14)] ?? 0, 0)
        assert.equal(task().nodes[0].node_values[0], 0, 'a valid report made far away is pending, never completion')
        assert.equal(state().taskRangeSignals.entries[key(14)].reported, true)
        assert.throws(() => report(15), /not active/)
        move(point(14), '999999999')
        assert.equal(state().taskEvents?.[key(14)] ?? 0, 0, 'uncontrolled actors cannot supply entry evidence')
        failSync(() => move(point(14)))
        const beforeEntry = database().revision
        const packets = move(point(14))
        assert.equal(state().taskEvents[key(14)], 1)
        if (layoutVersion === 5) {
            assert.equal(database().revision, beforeEntry + 1)
            assert(!store.pending.has(session.id))
            return
        }
        assert(
            packets.some(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoTaskSync').id &&
                    packet.data.tasks.some(
                        (row) =>
                            row.task_id === 500017 &&
                            row.nodes.some((node) => node.node_id === 14 && node.node_values[0] === 1),
                    ),
            ),
        )
        assert.equal(
            task().nodes[0].client_cond_after[0],
            false,
            'entry does not fabricate CondAfter or advance the node',
        )
        call('TaskClientCondAfter', { task_id: 500017, node_id: 14, indexes: [0] })
        call('TaskClientAfter', { task_id: 500017, node_id: 14 })
        assert(task().finish_nodes.includes(14))
        assert(!state().taskRangeSignals?.entries[key(14)])

        call('TaskClientBefore', { task_id: 500017, node_id: 15 })
        move(point(15))
        assert.equal(state().taskEvents?.[key(15)] ?? 0, 0, 'position without the configured report cannot complete')
        move({ x: 13425, y: 2, z: 11952 })
        report(15)
        assert.equal(
            state().taskEvents[key(15)],
            1,
            'same-instance earlier confirmed entry survives leaving the thin box',
        )
        call('TaskClientCondAfter', { task_id: 500017, node_id: 15, indexes: [0] })
        call('TaskClientAfter', { task_id: 500017, node_id: 15 })

        // Trusted late-node checkpoint, not a replay of intervening stories.
        store.transact(session.id, 0, (s) => {
            const t = s.tasks.find((row) => row.task_id === 500017)
            t.nodes = [makeNode(graph, 19, s)]
            t.finish_nodes = [1, 3, 14, 15, 18]
        })
        report(19)
        assert.equal(state().taskEvents?.[key(19)] ?? 0, 0)
        assert.equal(task().nodes[0].client_before, false)
        assert.equal(state().taskRangeSignals.entries[key(19)].entered, true)
        assert.throws(() => call('TaskClientCondAfter', { task_id: 500017, node_id: 19, indexes: [0] }), /pre-action/)
        failSync(() => call('TaskClientBefore', { task_id: 500017, node_id: 19 }))
        call('TaskClientBefore', { task_id: 500017, node_id: 19 })
        assert.equal(
            state().taskEvents[key(19)],
            1,
            'current preBefore report survives first acknowledgement and only then completes',
        )
        assert.equal(task().nodes[0].node_values[0], 1)
        assert.equal(task().nodes[0].client_cond_after[0], false)
        store.flushPending()
        const saved = JSON.parse(store.db.prepare('SELECT state FROM players WHERE account_id=?').get(session.id).state)
        assert.equal(saved.taskEvents[key(14)], 1)
        assert.equal(saved.taskEvents[key(15)], 1)
        assert.equal(saved.taskEvents[key(19)], 1)
        assert.equal(saved.taskRangeSignals, undefined, 'completed signals are pruned rather than accumulating')

        const completedKeys = [key(14), key(15), key(19)],
            token = session.token
        store.transact(session.id, 0, (s) => {
            s.taskEpochs[500017]++
            const t = s.tasks.find((row) => row.task_id === 500017)
            t.nodes = [makeNode(graph, 14, s)]
            t.finish_nodes = [1, 3]
            s.world.pos = { x: 13425, y: 2, z: 11952 }
        })
        report(14)
        assert.equal(state().taskRangeSignals.entries[key(14)].reported, true)
        const reentry = { token }
        call('EnterGame', { open_id: 'current-range-order', reconnect: true }, reentry)
        assert.equal(reentry.token, token, 'full reentry need not replace the transport token')
        assert.equal(state().taskRangeSignals, undefined, 'reentry clears only unfinished prior execution signals')
        for (const completed of completedKeys) assert.equal(state().taskEvents[completed], 1)
    } finally {
        store.close()
    }
}
