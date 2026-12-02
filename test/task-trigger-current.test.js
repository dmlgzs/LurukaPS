import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, taskNodeCompleted } from '../src/tasks.js'

test('real current106017 node7 completion accepts three configured tasks once and rolls back trigger acceptance with sync', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        graphs = new TaskGraphs(tables)
    const sourceId = 106017,
        nodeId = 7,
        targets = tables
            .get('task_trigger')
            .filter((r) => r.triggerCondition === `12045#${sourceId}#${nodeId}`)
            .map((r) => Number(r.taskId))
    assert.deepEqual(targets, [806005, 806006, 806007])
    const graph = graphs.get(sourceId),
        node = graph.nodes.get(nodeId),
        npc =
            node.__type_TaskConditionNodeData.conditionList[0].__type_TaskConditionBaseData
                .__type_TaskCondActiveNPCTriggerData
    const now = 1800000000,
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = {}
    let seq = 1
    const account = 'task-trigger-current-real-after'
    const call = (name, request = {}, who = session) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(who, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    const state = () => store.load(session.id).state
    const sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    const present = () => state().tasks.filter((t) => targets.includes(t.task_id))
    try {
        call('EnterGame', { open_id: account })
        const ancestors = new Set()
        function addParents(id) {
            for (const expression of String(tables.find('task', id)?.unlockcondition ?? '').split('|')) {
                const [kind, parent] = expression.split('#').map(Number)
                if (![2007, 12045].includes(kind) || ancestors.has(parent)) continue
                ancestors.add(parent)
                addParents(parent)
            }
        }
        addParents(sourceId)
        store.transact(session.id, 0, (s) => {
            // Trusted current post-prerequisite/node7 checkpoint, not a full
            // chapter replay. Neither this node completion nor targets seeded.
            s.tasks = [
                {
                    task_id: sourceId,
                    nodes: [makeNode(graph, nodeId, s)],
                    finish_nodes: [graph.start],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: now,
                },
            ]
            s.taskEpochs[sourceId] = 1
            s.taskRecords = [...ancestors].map((task_id) => ({ task_id, count: 1, time: now - 1 }))
            s.player.basic_info.lv = 50
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 20002)))
            s.world.pos = { x: npc.npcData.posX, y: npc.npcData.posY, z: npc.npcData.posZ }
        })
        const request = { task_id: sourceId, node_id: nodeId }
        call('TaskClientBefore', request)
        assert.equal(present().length, 0)
        assert.equal(taskNodeCompleted(state(), sourceId, nodeId), false)
        call('ClientBehaviourRecord', { key: 2519, args: [npc.npcData.createNpcId, sourceId, nodeId, 0, 1] })
        call('TaskClientCondAfter', { ...request, indexes: [0] })
        assert.equal(present().length, 0, 'condition ACK is not a completed task step')
        const repeatedSource = structuredClone(state())
        repeatedSource.taskRecords.push({ task_id: sourceId, count: 1, time: now - 1 })
        assert.equal(
            taskNodeCompleted(repeatedSource, sourceId, nodeId),
            false,
            'active attempt takes precedence over older whole-task completion',
        )
        const ready = state(),
            readySql = sql(),
            encode = protocol.encode
        let injected = false
        protocol.encode = function (name, data) {
            if (
                name === protocol.byName.get('CSProtoTaskSync').rsp &&
                data.new_task_ids?.some((id) => targets.includes(id))
            ) {
                injected = true
                throw Error('task-trigger-sync-failure')
            }
            return encode.call(this, name, data)
        }
        let failed = false
        try {
            call('TaskClientAfter', request)
        } catch (error) {
            assert.match(error.message, /task-trigger-sync-failure/)
            failed = true
        } finally {
            protocol.encode = encode
        }
        if (injected) {
            assert(failed)
            assert.deepEqual(state(), ready)
            assert.deepEqual(sql(), readySql)
        }
        const packets = call('TaskClientAfter', request)
        assert.equal(present().length, 3, 'current task_trigger completion did not enter all configured targets')
        assert(injected, 'acceptance must flow through current new-task synchronization')
        assert(taskNodeCompleted(state(), sourceId, nodeId))
        const syncs = packets
            .filter((p) => p.id === protocol.byName.get('CSProtoTaskSync').id)
            .map((p) => protocol.decode('SCTaskSync', p.payload))
        const fresh = syncs.find((s) => targets.every((id) => s.new_task_ids.includes(id)))
        assert(fresh)
        assert.equal(syncs.filter((s) => s.new_task_ids.some((id) => targets.includes(id))).length, 1)
        assert.deepEqual(
            fresh.new_task_ids.filter((id) => targets.includes(id)),
            targets,
        )
        assert(!fresh.trace_list.some((id) => targets.includes(id)), 'triggering side tasks does not force tracking')
        for (const id of targets) {
            const target = state().tasks.find((t) => t.task_id === id),
                targetGraph = graphs.get(id)
            assert.equal(state().taskEpochs[id], 1)
            assert.equal(target.client_trace, false)
            assert.deepEqual(
                target.nodes.map((n) => n.node_id),
                targetGraph.nodes.get(targetGraph.start).nextNodeIdList,
            )
            assert(
                fresh.tasks.some((t) => t.task_id === id && t.nodes.some((n) => n.node_id === target.nodes[0].node_id)),
            )
        }
        const epochs = targets.map((id) => state().taskEpochs[id])
        const duplicate = call('TaskClientAfter', request)
        assert(
            !duplicate
                .filter((p) => p.id === protocol.byName.get('CSProtoTaskSync').id)
                .some((p) => protocol.decode('SCTaskSync', p.payload).new_task_ids.some((id) => targets.includes(id))),
        )
        assert.equal(present().length, 3)
        assert.deepEqual(
            targets.map((id) => state().taskEpochs[id]),
            epochs,
        )
        store.flushPending()
        const saved = JSON.parse(sql().state)
        assert(targets.every((id) => saved.tasks.filter((t) => t.task_id === id).length === 1))
        call('EnterGame', { open_id: account, reconnect: true }, {})
        assert.equal(present().length, 3)
        assert.deepEqual(
            targets.map((id) => state().taskEpochs[id]),
            epochs,
        )
        // A valid already-completed target stays completed, not reaccepted on
        // another persistent evaluation of the same source fact.
        const completedId = targets[0]
        store.transact(session.id, 0, (s) => {
            s.tasks = s.tasks.filter((t) => t.task_id !== completedId)
            s.taskRecords.push({ task_id: completedId, count: 1, time: now })
        })
        call('TaskClientAfter', request)
        assert(!state().tasks.some((t) => t.task_id === completedId))
        assert.equal(state().taskEpochs[completedId], epochs[0])
    } finally {
        store.close()
    }
})
