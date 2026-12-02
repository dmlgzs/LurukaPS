import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'

test('current231002/41 NPC early report stays pending until real Before, then CondAfter/After; rollback and stale trace stay isolated', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    const game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        graph = new TaskGraphs(tables).get(231002)
    let seq = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game
            .dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
            .map((p) => ({ id: p.id, data: protocol.decode(protocol.byId.get(p.id).rsp, p.payload) }))
    }
    const state = () => store.load(session.id).state
    const task = () => state().tasks.find((t) => t.task_id === 231002)
    const key = () => deliveryKey(state(), 231002, 41, 0)
    const sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    const report = () => call('ClientBehaviourRecord', { key: 2519, args: [0, 231002, 41, 0, 1] })
    try {
        call('EnterGame', { open_id: 'npc-pre-before-41' })
        store.transact(session.id, 0, (s) => {
            s.world.map_id = 101
            s.world.pos = { x: -90000, y: 0, z: -90000 }
            s.player.basic_info.lv = 30
            s.taskEpochs ??= {}
            s.taskEpochs[231002] = 1
            s.tasks = [
                {
                    task_id: 231002,
                    nodes: [makeNode(graph, 41, s)],
                    finish_nodes: [29, 40],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
        })
        const position = structuredClone(state().world.pos)
        report()
        assert.equal(task().nodes[0].client_before, false)
        assert.equal(task().nodes[0].node_values[0], 0)
        assert.equal(state().taskEvents?.[key()] ?? 0, 0)
        assert.equal(state().taskNpcRangeReports.kind, 'npc-configured-report')
        assert(state().taskNpcRangeReports.entries[key()])
        assert.equal(state().taskRangeSignals, undefined, 'NPC reports do not create hero entered signals')
        assert.throws(() => call('TaskClientCondAfter', { task_id: 231002, node_id: 41, indexes: [0] }), /pre-action/)
        assert.throws(
            () => call('ClientBehaviourRecord', { key: 2519, args: [231002016, 231002, 41, 0, 1] }),
            /target mismatch/,
        )
        const before = structuredClone(state()),
            saved = sql(),
            encode = protocol.encode
        protocol.encode = function (name, value) {
            if (name === protocol.byName.get('CSProtoTaskSync').rsp) throw Error('npc-before-first-encode')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => call('TaskClientBefore', { task_id: 231002, node_id: 41 }), /npc-before-first-encode/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved, 'first encode failure preserves pending and SQL together')
        const packets = call('TaskClientBefore', { task_id: 231002, node_id: 41 })
        assert.equal(task().nodes[0].node_values[0], 1)
        assert.equal(state().taskEvents[key()], 1)
        assert.equal(task().nodes[0].client_cond_after[0], false)
        assert.equal(state().taskNpcRangeReports, undefined)
        const ack = packets.findIndex((p) => p.id === protocol.byName.get('CSProtoTaskClientBefore').id)
        const sync = packets.findIndex(
            (p) =>
                p.id === protocol.byName.get('CSProtoTaskSync').id &&
                p.data.tasks?.some(
                    (t) =>
                        t.task_id === 231002 &&
                        t.nodes?.some((n) => n.node_id === 41 && n.client_before && n.node_values[0] === 1),
                ),
        )
        assert(sync >= 0 && sync < ack, 'authoritative completed value precedes the real Before null reply')
        call('TaskClientCondAfter', { task_id: 231002, node_id: 41, indexes: [0] })
        call('TaskClientAfter', { task_id: 231002, node_id: 41 })
        assert(task().finish_nodes.includes(41))
        assert(task().nodes.some((n) => n.node_id === 42))
        assert.deepEqual(state().world.pos, position, 'No player pose is converted into NPC movement')
        // Same current continuation: a pre-Before42 report cancelled by trace
        // must not complete or block the following real Before.
        call('ClientBehaviourRecord', { key: 2519, args: [0, 231002, 42, 0, 1] })
        call('TaskClientTrace', { task_id: 231002, is_trace: false })
        call('TaskClientBefore', { task_id: 231002, node_id: 42 })
        assert.equal(task().nodes.find((n) => n.node_id === 42).client_before, true)
        assert.equal(task().nodes.find((n) => n.node_id === 42).node_values[0], 0)
        assert.equal(state().taskNpcRangeReports, undefined)
        const persisted = JSON.parse(sql().state)
        assert.equal(persisted.taskEvents[deliveryKey(persisted, 231002, 41, 0)], 1)
        assert.equal(persisted.taskEvents[deliveryKey(persisted, 231002, 42, 0)] ?? 0, 0)
    } finally {
        store.close()
    }
})
