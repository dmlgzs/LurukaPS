import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { TaskGraphs, acceptTask } from '../src/tasks.js'

test('current condition and rewardful After callbacks retain original wire, SQL durability before the reply and failure atomicity in a local draft', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'luruka-task-local-')),
        file = path.join(directory, 'private.sqlite'),
        previousNow = Date.now,
        copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
    Date.now = () => 1800000000000
    let f
    try {
        f = petModelFixture('task-local-durable', file)
        if (f.store.layoutVersion === 5) f.store.setOnline(f.session.id, true, f.session.token)
        f.game.syncOptimization = false
        const graphs = new TaskGraphs(f.tables),
            checkpoint = (taskId, nodeId, pointId, batch = false) => {
                f.store.transact(f.session.id, 0, (state) => {
                    state.tasks = []
                    Object.assign(state.world, f.tables.position(f.tables.find('world_borthpos', pointId)))
                    acceptTask(graphs.get(taskId), state, f.game.clock(), [nodeId])
                })
                // The test begins at an accepted current graph node; it does
                // not replay the main story or install a completion counter.
                const request = { task_id: taskId, node_id: nodeId }
                f.call(
                    batch ? 'MultiTaskClientBefore' : 'TaskClientBefore',
                    batch ? { task_params: [request] } : request,
                )
            },
            wire = (packets) => packets.map((p) => ({ id: p.id, seq: p.seq, bytes: p.payload.toString('hex') })),
            equivalent = async (name, request, sqlFault = false, keepPending = false) => {
                if (!keepPending) f.store.flushPending()
                const hadPending = f.store.pending.has(f.session.id)
                const before = copy(f.state()),
                    disk = committedPlayer(f.store, f.session.id),
                    entry = f.protocol.byName.get('CSProto' + name),
                    frame = { id: entry.id, seq: 75000, payload: f.protocol.encode(entry.req, request) },
                    transact = f.store.transact.bind(f.store),
                    abort = Error('original-task-draft-only')
                let expectedState, expectedWire
                f.store.transact = (id, message, fn, options) =>
                    message === entry.id
                        ? transact(
                              id,
                              message,
                              (state, context) => {
                                  expectedWire = wire(fn(state, context))
                                  expectedState = copy(state)
                                  throw abort
                              },
                              { ...options, local: false, asyncCommit: false },
                          )
                        : transact(id, message, fn, options)
                try {
                    assert.throws(
                        () => f.game.dispatch(f.session, frame, () => true),
                        (error) => error === abort,
                    )
                } finally {
                    f.store.transact = transact
                }
                const unchanged = () => {
                    assert.deepEqual(copy(f.state()), before)
                    assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
                    assert.equal(f.store.pending.has(f.session.id), hadPending)
                }
                unchanged()
                const encode = f.protocol.encode
                f.protocol.encode = function (type, ...args) {
                    if (type === entry.rsp) throw Error('task-local-ack-codec')
                    return encode.call(this, type, ...args)
                }
                try {
                    assert.throws(() => f.game.dispatch(f.session, frame, () => true), /task-local-ack-codec/)
                } finally {
                    f.protocol.encode = encode
                }
                unchanged()
                if (sqlFault) {
                    f.store.db.exec(
                        "CREATE TRIGGER fail_task_local BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'task-local-sql'); END",
                    )
                    try {
                        // The previous storage layout commits, and fails, before returning.
                        await assert.rejects(
                            async () => f.game.dispatch(f.session, frame, () => true),
                            /task-local-sql/,
                        )
                    } finally {
                        f.store.db.exec('DROP TRIGGER fail_task_local')
                    }
                    unchanged()
                }
                const reply = f.game.dispatch(f.session, frame, () => true)
                if (f.store.layoutVersion === 5)
                    assert.equal(typeof reply.then, 'function', 'the reply waits for the writer')
                const packets = await reply
                assert.deepEqual(wire(packets), expectedWire)
                assert.deepEqual(copy(f.state()), expectedState)
                const saved = committedPlayer(f.store, f.session.id)
                assert.equal(saved.revision, disk.revision + 1)
                assert.deepEqual(copy(saved.persisted.tasks), expectedState.tasks)
                assert.deepEqual(copy(saved.persisted.taskAfterReceipts), expectedState.taskAfterReceipts)
                assert.deepEqual(copy(saved.persisted.player.heros_info), expectedState.player.heros_info)
                assert.deepEqual(copy(saved.persisted.taskEvents), expectedState.taskEvents)
                assert.deepEqual(copy(saved.persisted.world.pos), expectedState.world.pos)
                assert.deepEqual(copy(saved.persisted.clientBehaviour), expectedState.clientBehaviour)
                assert.equal(f.store.pending.has(f.session.id), false)
                return packets
            }
        checkpoint(203003, 2, 10101, true)
        const condition = graphs.get(203003).nodes.get(2).__type_TaskConditionNodeData.conditionList[0],
            data = condition.__type_TaskConditionBaseData.__type_TaskCondActiveNPCTriggerData
        // A controlled acknowledged position-only draft exercises the pending
        // handoff. The large-account diagnostic separately uses real StateUpdate.
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                state.world.pos = { ...state.world.pos, x: state.world.pos.x + 1 }
            },
            { defer: true, local: true, managedRows: true, movementOnly: () => true },
        )
        assert(f.store.pending.has(f.session.id))
        await equivalent(
            'ClientBehaviourRecord',
            { key: condition.conditionId, args: [data.createNpcId, 203003, 2, 0, 1] },
            true,
            true,
        )
        await equivalent('TaskClientCondAfter', { task_id: 203003, node_id: 2, indexes: [0] })
        assert.equal(f.state().tasks.find((row) => row.task_id === 203003).nodes[0].client_cond_after[0], true)
        await equivalent('MultiTaskClientCondAfter', { task_params: [{ task_id: 203003, node_id: 2, indexes: [0] }] })
        f.call('TaskClientAfter', { task_id: 203003, node_id: 2 })
        assert(
            f
                .state()
                .tasks.find((row) => row.task_id === 203003)
                .finish_nodes.includes(2),
        )
        // Current106009/10 has an authored hero reward. Prove that COW does not
        // leak a new roster entry through either encoding or SQL rollback.
        f.store.transact(f.session.id, 0, (state) => {
            state.player.heros_info.heros = state.player.heros_info.heros.filter((hero) => hero.conf_id !== 108001)
        })
        checkpoint(106009, 10, 10045)
        const rewardRequest = { task_params: [{ task_id: 106009, node_id: 10 }] },
            packets = await equivalent('MultiTaskClientAfter', rewardRequest, true),
            response = f.protocol.decode(
                'cs.Rewards',
                packets.find((p) => p.id === f.protocol.byName.get('CSProtoMultiTaskClientAfter').id).payload,
            )
        assert(response.rewards.some((row) => row.itemtype === 1 && row.itemid === 108001))
        assert.equal(f.state().player.heros_info.heros.filter((hero) => hero.conf_id === 108001).length, 1)
        await equivalent('ClientBehaviourRecord', { key: 0, args: [42] })
        assert.deepEqual(f.state().clientBehaviour.at(-1), { key: 0, args: [42], time: f.game.clock() })
        const retry = f.call('MultiTaskClientAfter', rewardRequest)
        assert.deepEqual(
            f.protocol.decode(
                'cs.Rewards',
                retry.find((p) => p.id === f.protocol.byName.get('CSProtoMultiTaskClientAfter').id).payload,
            ).rewards,
            [],
        )
        assert.equal(f.state().player.heros_info.heros.filter((hero) => hero.conf_id === 108001).length, 1)
    } finally {
        f?.store.close()
        Date.now = previousNow
    }
})
