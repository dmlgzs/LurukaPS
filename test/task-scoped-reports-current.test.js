import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, nodeConditions } from '../src/tasks.js'
import { deliveryKey } from '../src/task-delivery.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'
import { recordTaskBehaviour } from '../src/task-events.js'

test('current scoped page and fractal reports acknowledge proved terminal callbacks without crediting missing or new-attempt progress', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 }),
        graph = new TaskGraphs(tables).get(106002)
    let sequence = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: sequence++, payload: protocol.encode(e.req, r) })
    }
    const state = () => store.load(session.id).state
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
    })
    const page = { key: 2508, args: [106002, 1] },
        fractalIndex = nodeConditions(graph.nodes.get(56)).findIndex((q) => q.conditionId === 2526),
        fractalData = nodeConditions(graph.nodes.get(56))[fractalIndex].__type_TaskConditionBaseData
            .__type_TaskCondFractalPetCatchData
    const fractal = { key: 2526, args: [106002, fractalData.enemyData.createNpcId, fractalData.uniKey, 2] }
    try {
        assert(fractalIndex >= 0)
        assert.equal(nodeConditions(graph.nodes.get(65))[0].conditionId, 2508)
        call('EnterGame', { open_id: 'task-scoped-current' })
        store.transact(session.id, 0, (s) => {
            // Qualified current post-capture save; only the page condition is
            // executed below, not the preceding main quest/battle/tutorial.
            s.tasks = [
                {
                    task_id: 106002,
                    nodes: [makeNode(graph, 65, s)],
                    finish_nodes: [graph.start, 56],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
            s.taskEpochs = { ...s.taskEpochs, 106002: 1 }
            s.taskRecords = [{ task_id: 106001, count: 1, time: 1 }]
            s.characterCustomized = true
            s.world.map_id = 102
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            delete s.pendingCharacterTask
            grantRewards(tables, s, [{ itemtype: 5, itemid: 500297, itemnum: 1 }])
            s.taskEvents = { ...s.taskEvents, [deliveryKey(s, 106002, 56, fractalIndex)]: 2 }
        })
        call('TaskClientBefore', { task_id: 106002, node_id: 65 })
        call('ClientBehaviourRecord', page)
        call('TaskClientCondAfter', { task_id: 106002, node_id: 65, indexes: [0] })
        call('TaskClientAfter', { task_id: 106002, node_id: 65 })
        assert(
            state()
                .tasks.find((t) => t.task_id === 106002)
                .finish_nodes.includes(65),
        )
        const beforePage = snapshot()
        call('ClientBehaviourRecord', page)
        assert.deepEqual(snapshot(), beforePage, 'committed page replay has no state/SQL/pending changes')
        store.transact(session.id, 0, (s) => {
            // The next optional page is active but has not acknowledged Before.
            // An older mandatory page receipt cannot satisfy that live gate.
            s.tasks.find((t) => t.task_id === 106002).nodes = [makeNode(graph, 62, s)]
        })
        const unready = snapshot()
        assert.throws(
            () => call('ClientBehaviourRecord', page),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), unready)
        store.transact(session.id, 0, (s) => {
            s.tasks.find((t) => t.task_id === 106002).nodes = [makeNode(graph, 61, s)]
        })
        const beforeFractal = snapshot()
        call('ClientBehaviourRecord', fractal)
        assert.deepEqual(snapshot(), beforeFractal, 'already credited catch stage is not repeated after its node ends')
        assert.throws(
            () =>
                call('ClientBehaviourRecord', { ...fractal, args: [106002, fractal.args[1], fractal.args[2] + 1, 2] }),
            (e) => e.code === ErrorCode.InvalidArgument,
        )

        store.transact(session.id, 0, (s) => {
            s.taskEvents[deliveryKey(s, 106002, 56, fractalIndex)] = 1
        })
        const stageOne = snapshot()
        call('ClientBehaviourRecord', { ...fractal, args: [...fractal.args.slice(0, 3), 1] })
        assert.deepEqual(snapshot(), stageOne)
        assert.throws(
            () => call('ClientBehaviourRecord', fractal),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), stageOne, 'a stage-one receipt never authorizes a missing stage-two report')

        store.transact(session.id, 0, (s) => {
            s.taskEvents = {}
        })
        const missing = snapshot()
        assert.throws(
            () => call('ClientBehaviourRecord', page),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(
            snapshot(),
            missing,
            'mandatory terminal node without a receipt is not inferred from completion',
        )
        const optionalIndex = nodeConditions(graph.nodes.get(62)).findIndex((q) => q.conditionId === 2508),
            optional = nodeConditions(graph.nodes.get(62))[optionalIndex]
        assert.equal(optional.__type_TaskConditionBaseData.unneedCompleted, true)
        store.transact(session.id, 0, (s) => {
            // Valid committed NPC/optional-page boundary. The optional page
            // need not have emitted anything before this node was completed.
            const task = s.tasks.find((t) => t.task_id === 106002)
            task.finish_nodes.push(62)
            task.nodes = [makeNode(graph, graph.end, s)]
        })
        const lateOptional = snapshot()
        call('ClientBehaviourRecord', page)
        assert.deepEqual(
            snapshot(),
            lateOptional,
            'optional late receipt never adds event credit or acknowledges Before',
        )
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords.push({ task_id: 106002, count: 1, time: 1800000000 })
        })
        const completed = snapshot()
        const completedDraft = structuredClone(completed.state)
        assert.equal(
            recordTaskBehaviour(
                { state: completedDraft, tables, push: () => assert.fail('late report pushed progress') },
                page,
            ),
            true,
        )
        assert.deepEqual(completedDraft, completed.state, 'the scoped handler does not modify a completed task')
        call('ClientBehaviourRecord', page)
        // Normal dispatch observers may accept newly unlocked tasks after the
        // explicit completed-save checkpoint. They remain enabled and durable.
        assert.deepEqual(state().taskEvents, completed.state.taskEvents)
        assert.deepEqual(state().taskRecords, completed.state.taskRecords)
        assert.deepEqual(state().pets, completed.state.pets)
        assert.deepEqual(state().player.sbag_infos, completed.state.player.sbag_infos)
        const completedSettled = snapshot()
        call('ClientBehaviourRecord', page)
        assert.deepEqual(snapshot(), completedSettled, 'a settled completed-task ACK has no write or progress')
        assert.throws(
            () => call('ClientBehaviourRecord', fractal),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        store.transact(session.id, 0, (s) => {
            // An explicitly reset attempt is authoritative over an older
            // task completion record and older-epoch event keys.
            s.taskEpochs[106002] = 2
            s.taskEvents = { [`106002:1:65:0`]: 1 }
            s.tasks = [
                {
                    task_id: 106002,
                    nodes: [makeNode(graph, 61, s)],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1800000000,
                },
            ]
        })
        const reset = snapshot()
        assert.throws(
            () => call('ClientBehaviourRecord', page),
            (e) => e.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(snapshot(), reset)
        assert.throws(
            () => call('ClientBehaviourRecord', { key: 2508, args: [202005, 1] }),
            (e) => e.code === ErrorCode.PlayerTaskNotFound,
        )
        assert.deepEqual(snapshot(), reset, 'an unowned configured task cannot borrow another task receipt')
    } finally {
        store.close()
    }
})
