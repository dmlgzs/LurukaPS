import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, nodeConditions, taskSnapshot } from '../src/tasks.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)

test('a current begin-callback story holds only its owner while another task receives durable pre/condition acknowledgements', () => {
    const store = new Store(':memory:', { flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {},
        graphs = new TaskGraphs(tables),
        owner = { task_id: 106015, node_id: 30 },
        other = { task_id: 206036, node_id: 9 }
    let seq = 1
    const call = (name, data) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    const syncEntry = protocol.byName.get('CSProtoTaskSync')
    const syncs = (packets) =>
        packets.filter((p) => p.id === syncEntry.id).map((p) => protocol.decode(syncEntry.rsp, p.payload))
    const saved = () => store.load(session.id).state
    const database = () => store.db.prepare('select state,revision from players where account_id=?').get(session.id)
    const ownerHeld = (snapshots) => {
        for (const snapshot of snapshots) {
            assert.ok(
                !snapshot.tasks?.some((task) => task.task_id === owner.task_id),
                'story owner successor must remain unpublished',
            )
            assert.ok(!snapshot.del_tasks?.includes(owner.task_id), 'holding an owner must not delete its client task')
        }
    }
    try {
        call('EnterGame', { open_id: 'current-story-sync-isolation' })
        // Isolate two actual, compatible map100 leaves. This is not a replay
        // of their prerequisites or a claim that a Unity story was played.
        store.transact(session.id, 0, (state) => {
            Object.assign(state.world, tables.position(tables.find('world_borthpos', 10052)))
            state.player.basic_info.lv = 50
            state.taskEpochs[owner.task_id] = 1
            state.taskEpochs[other.task_id] = 1
            state.tasks = [owner, other].map(({ task_id, node_id }) => ({
                task_id,
                nodes: [{ ...makeNode(graphs.get(task_id), node_id, state), client_before: task_id === owner.task_id }],
                finish_nodes: [graphs.get(task_id).start],
                reward_nodes: [],
                client_trace: task_id === owner.task_id,
            }))
            state.taskRecords = tables
                .get('task')
                .filter((row) => ![owner.task_id, other.task_id].includes(row.id))
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.player.sbag_infos.items = [
                { itemid: 306002, itemnum: 1, guid: '12', itemtype: 3 },
                { itemid: 306003, itemnum: 1, guid: '13', itemtype: 3 },
                { itemid: 306000, itemnum: 1, guid: '14', itemtype: 3 },
            ]
        })
        call('TaskSubmitItem', { ...owner, node_index: 0, items: [] })
        call('TaskClientCondAfter', { ...owner, indexes: [0] })
        const held = call('TaskClientAfter', owner)
        assert.deepEqual(saved().pendingTaskStorySync.stories, [{ story_id: 101155, tag: 0 }])
        assert.equal(saved().tasks.find((task) => task.task_id === owner.task_id).nodes[0].node_id, 33)
        ownerHeld(syncs(held))

        const before = call('TaskClientBefore', other),
            beforeSyncs = syncs(before),
            beforeReply = before.findIndex((p) => p.id === protocol.byName.get('CSProtoTaskClientBefore').id)
        assert.ok(
            beforeSyncs.some((snapshot) =>
                snapshot.tasks?.some((task) => task.task_id === other.task_id && task.nodes[0].client_before),
            ),
            'another task needs its pre-action flag before the empty ACK',
        )
        assert.ok(before.findIndex((p) => p.id === syncEntry.id) < beforeReply)
        ownerHeld(beforeSyncs)
        // Full snapshots from other producers must obey the same owner hold.
        ownerHeld([taskSnapshot(tables, saved())])

        const condition = nodeConditions(graphs.get(other.task_id).nodes.get(other.node_id))[0],
            target = condition.__type_TaskConditionBaseData.__type_TaskCondActiveNPCTriggerData.createNpcId
        call('ClientBehaviourRecord', { key: 2519, args: [target, other.task_id, other.node_id, 0, 1] })
        store.flushPending()
        const stateBefore = structuredClone(saved()),
            dbBefore = database(),
            originalEncode = protocol.encode
        protocol.encode = function (name, data) {
            if (
                name === syncEntry.rsp &&
                data.tasks?.some((task) => task.task_id === other.task_id && task.nodes[0].client_cond_after?.[0])
            )
                throw new Error('injected unrelated task sync encoding failure')
            return originalEncode.call(this, name, data)
        }
        try {
            assert.throws(() => call('TaskClientCondAfter', { ...other, indexes: [0] }), /injected unrelated task sync/)
        } finally {
            protocol.encode = originalEncode
        }
        assert.deepEqual(saved(), stateBefore)
        assert.deepEqual(database(), dbBefore)
        const afterCondition = call('TaskClientCondAfter', { ...other, indexes: [0] }),
            conditionSyncs = syncs(afterCondition)
        assert.ok(
            conditionSyncs.some((snapshot) =>
                snapshot.tasks?.some((task) => task.task_id === other.task_id && task.nodes[0].client_cond_after[0]),
            ),
        )
        assert.ok(
            afterCondition.findIndex((p) => p.id === syncEntry.id) <
                afterCondition.findIndex((p) => p.id === protocol.byName.get('CSProtoTaskClientCondAfter').id),
        )
        ownerHeld(conditionSyncs)
        assert.ok(saved().pendingTaskStorySync)

        const storyOver = call('SetStoryId', { story_id: 101155, story_type: 2, is_skip: true, tag: 0, param: 0 })
        assert.equal(saved().pendingTaskStorySync, undefined)
        assert.ok(
            syncs(storyOver).some((snapshot) =>
                snapshot.tasks?.some((task) => task.task_id === owner.task_id && task.nodes[0].node_id === 33),
            ),
        )
        call('TaskClientBefore', { task_id: owner.task_id, node_id: 33 })
        assert.equal(saved().tasks.find((task) => task.task_id === owner.task_id).nodes[0].client_before, true)
        store.flushPending()
        const durable = JSON.parse(database().state)
        assert.equal(durable.tasks.find((task) => task.task_id === other.task_id).nodes[0].client_cond_after[0], true)
        assert.equal(durable.pendingTaskStorySync, undefined)
        assert.deepEqual(
            durable.player.sbag_infos.items.map((item) => item.itemnum),
            [0, 0, 0],
        )
    } finally {
        store.close()
    }
})
