import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, asList } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'

test('current9884 stores a configured solo task waypoint before its ACK and survives a private database restart without progressing the task', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-task-waypoint-')),
        file = path.join(directory, 'case.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        graphs = new TaskGraphs(tables),
        graph = graphs.get(500001),
        now = 1800000000
    let store,
        game,
        session = {},
        sequence = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now })
        },
        state = () => store.load(session.id).state,
        task = () => state().tasks.find((row) => row.task_id === 500001),
        call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            assert(entry, 'Current request is not registered: ' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: sequence++,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        report = (waypoint_id) => call('TaskNodeTargetWayPointId', { task_id: 500001, node_id: 12, waypoint_id })
    try {
        build()
        call('EnterGame', { open_id: 'solo-current-target-waypoint' })
        const id = session.id
        store.transact(id, 0, (draft) => {
            // Explicit current-node checkpoint,not a story replay or live-save repair.
            draft.tasks.push({
                task_id: 500001,
                nodes: [makeNode(graph, 12, draft)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: false,
                start_time: now,
            })
            ;(draft.taskEpochs ??= {})[500001] = 1
        })
        const before = structuredClone(task()),
            world = structuredClone(state().world),
            assets = structuredClone(state().player),
            values = before.nodes[0].node_values,
            configured =
                graph.nodes.get(12).__type_TaskConditionNodeData.conditionList[0].__type_TaskConditionBaseData.mapData
                    .waypoints
        assert.deepEqual(
            configured.map((row) => row.waypointId),
            [12001, 12002, 12003],
        )
        const packets = report(12001),
            syncIndex = packets.findIndex(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoTaskSync').id &&
                    decode(packet).tasks.some((row) => row.task_id === 500001),
            ),
            ackIndex = packets.findIndex((packet) => packet.id === 9884)
        assert(
            syncIndex >= 0 && ackIndex > syncIndex,
            'Current callback refreshes the trace from TaskStore immediately',
        )
        assert.deepEqual(decode(packets[ackIndex]), {})
        const payload = decode(packets[syncIndex])
        assert.equal(payload.tasks.length, 1)
        assert.equal(payload.tasks[0].nodes.find((node) => node.node_id === 12).target_waypoint_id, 12001)
        assert.equal(task().nodes[0].target_waypoint_id, 12001)
        assert.deepEqual(task().nodes[0].node_values, values)
        assert.equal(task().nodes[0].client_before, false)
        assert.deepEqual(task().finish_nodes, [])
        assert.deepEqual(state().world, world, 'Navigation selection must not teleport or create map progress')
        assert.deepEqual(
            state().player,
            assets,
            'Navigation selection must not grant resources or consume a task reward',
        )
        const stable = structuredClone(task())
        assert(report(12001).some((packet) => packet.id === 9884))
        assert.deepEqual(
            task(),
            stable,
            'Repeated valid waypoint is a successful cache resync,not TaskWayPointNotChange',
        )
        assert.throws(
            () => report(12099),
            (error) => error.code === ErrorCode.TaskWayPointInvalid,
        )
        assert.deepEqual(task(), stable)
        const original = game.packet
        let changed = false
        try {
            game.packet = function (name, value, ...args) {
                if (
                    name === 'CSProtoTaskSync' &&
                    value.tasks
                        ?.find((row) => row.task_id === 500001)
                        ?.nodes.some((node) => node.target_waypoint_id === 12003)
                ) {
                    changed = true
                    throw Error('injected-waypoint-cache-sync')
                }
                return original.call(this, name, value, ...args)
            }
            assert.throws(() => report(12003), /injected-waypoint-cache-sync/)
        } finally {
            game.packet = original
        }
        assert(changed)
        assert.deepEqual(task(), stable, 'Encoding failure rolls back the target selection before ACK')
        report(12002)
        store.close()
        store = null
        session = {}
        build()
        const login = call('EnterGame', { open_id: 'solo-current-target-waypoint' }),
            snapshot = login
                .filter((packet) => packet.id === protocol.byName.get('CSProtoTaskSync').id)
                .map(decode)
                .flatMap((row) => row.tasks ?? [])
                .find((row) => row.task_id === 500001)
        assert.equal(session.id, id)
        assert(snapshot)
        assert.equal(snapshot.nodes.find((node) => node.node_id === 12).target_waypoint_id, 12002)
        assert.deepEqual(task().nodes[0].node_values, values)
        store.transact(id, 0, (draft) => {
            draft.pendingTaskStorySync = {
                task_id: 500001,
                node_id: 11,
                stories: [{ story_id: 100604, tag: 0 }],
                extra: {},
            }
        })
        const held = report(12003)
        assert.equal(task().nodes[0].target_waypoint_id, 12003)
        assert(
            !held.some(
                (packet) =>
                    packet.id === protocol.byName.get('CSProtoTaskSync').id &&
                    decode(packet).tasks.some((row) => row.task_id === 500001),
            ),
            'The existing same-task story barrier must not leak successor nodes through a navigation update',
        )
        assert(held.some((packet) => packet.id === 9884))
        store.transact(id, 0, (draft) => {
            delete draft.pendingTaskStorySync
            const current = draft.tasks.find((row) => row.task_id === 500001),
                next = asList(graph.nodes.get(12).nextNodeIdList)[0]
            current.finish_nodes.push(12)
            current.nodes = [makeNode(graph, next, draft)]
        })
        const advanced = structuredClone(task()),
            late = report(12001)
        assert(late.some((packet) => packet.id === 9884))
        assert.deepEqual(task(), advanced, 'A late report for a finished node cannot resurrect it')
        // No current TaskAbandon request exists. Qualify the inactive boundary
        // directly instead of inventing or reviving that historical protocol.
        store.transact(id, 0, (draft) => {
            draft.tasks = draft.tasks.filter((row) => row.task_id !== 500001)
        })
        assert.throws(
            () => report(12001),
            (error) => error.code === ErrorCode.PlayerTaskNotFound,
        )
        assert.equal(
            state().tasks.some((row) => row.task_id === 500001),
            false,
        )
    } finally {
        store?.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'lurukaps-task-waypoint-'))
        for (const name of fs.readdirSync(directory)) {
            assert(['case.sqlite', 'case.sqlite-journal', 'case.sqlite-wal', 'case.sqlite-shm'].includes(name))
            fs.unlinkSync(path.join(directory, name))
        }
        fs.rmdirSync(directory)
    }
})
