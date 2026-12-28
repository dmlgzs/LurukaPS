import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { liveTaskFixture } from './admin-live-task-fixture.js'

test('live node switch deletes the old client task before rebuilding and retires its callbacks without rewards', async () => {
    const f = await liveTaskFixture()
    try {
        const detail = await f.detail()
        assert.equal(detail.data.item.onlineEditable, true, detail.data.item.onlineReason)
        assert.equal(detail.data.item.nodes.find((node) => node.id === 4).onlineReason, '')
        const task = f.task(),
            epoch = f.state().taskEpochs[f.taskId]
        f.edit((state) => {
            const current = state.tasks.find((row) => row.task_id === f.taskId)
            current.reward_nodes = [f.graph.start]
            state.taskAfterReceipts = { [`${f.taskId}:${epoch}:${f.graph.start}:after`]: [] }
        })
        const before = structuredClone(f.state())
        const operation = {
            taskId: f.taskId,
            status: 'active',
            activeNodes: [4],
            finishedNodes: task.finish_nodes,
            goals: [
                { nodeId: 4, index: 0, value: 1 },
                { nodeId: 4, index: 1, value: 0 },
            ],
            trace: false,
        }
        const preview = await f.preview(operation)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        assert(preview.data.rollbackBackup)
        f.edit((state) => {
            state.world.pos.x += 47
            state.liveTaskConcurrentProgress = { keep: true }
        })
        const start = f.client.trace.length,
            requestId = randomUUID()
        const atomic = structuredClone(f.state()),
            packet = f.server.game.packet
        f.server.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoTaskSync' && value.del_tasks?.includes(f.taskId)) throw Error('live-task-codec')
            return packet.call(this, name, value, ...args)
        }
        try {
            assert.equal((await f.commit(preview.data.token, requestId)).status, 500)
            assert.deepEqual(f.state(), atomic)
            assert.equal(f.server.admin.gm.find.get(requestId), undefined)
        } finally {
            f.server.game.packet = packet
        }
        const saved = await f.commit(preview.data.token, requestId)
        assert.equal(saved.status, 200, JSON.stringify(saved.data))
        assert.equal(saved.data.sync, 'enqueued')
        await f.client.barrier()
        const syncs = f.syncs(start)
        const removed = syncs.findIndex((sync) => sync.del_tasks.includes(f.taskId))
        const added = syncs.findIndex((sync) => sync.tasks.some((row) => row.task_id === f.taskId))
        assert(removed >= 0 && added > removed)
        const wire = syncs[added].tasks.find((row) => row.task_id === f.taskId)
        assert.equal(wire.nodes[0].node_id, 4)
        assert.deepEqual(wire.nodes[0].node_values, [1, 0])
        assert.equal(wire.nodes[0].client_before, false)
        assert.deepEqual(wire.nodes[0].client_cond_after, [false, false])
        assert(syncs[added].del_trace_list.includes(f.taskId))
        assert.equal(f.state().taskEpochs[f.taskId], epoch)
        assert.deepEqual(f.task().finish_nodes, before.tasks.find((row) => row.task_id === f.taskId).finish_nodes)
        assert.deepEqual(f.task().reward_nodes, [f.graph.start])
        assert.deepEqual(f.state().taskAfterReceipts, before.taskAfterReceipts)
        assert.equal(f.state().world.pos.x, before.world.pos.x + 47)
        assert.deepEqual(f.state().liveTaskConcurrentProgress, { keep: true })
        const committed = structuredClone(f.state())
        assert.equal((await f.commit(preview.data.token, requestId)).data.repeated, true)
        assert.deepEqual(f.state(), committed)

        // These old reports were already in flight when the external editor
        // switched nodes. They must neither execute the old node nor pay it.
        for (const [name, extra] of [
            ['TaskClientBefore', {}],
            ['TaskClientCondAfter', { indexes: [0] }],
            ['TaskClientAfter', {}],
        ]) {
            const result = await f.client.call(name, { task_id: f.taskId, node_id: 3, ...extra })
            assert.equal(result.frame.error, 0, name)
            if (result.data.rewards) assert.deepEqual(result.data.rewards, [])
        }
        assert.equal(f.task().nodes[0].node_id, 4)
        assert.deepEqual(f.task().reward_nodes, [f.graph.start])
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold)
        assert.equal((await f.preview({ ...operation, activeNodes: [3], goals: [] })).status, 409)
        assert.equal((await f.client.call('TaskClientBefore', { task_id: f.taskId, node_id: 4 })).frame.error, 0)
        assert.equal(f.task().nodes[0].client_before, true, 'the new node retains its normal protocol path')
        await f.reconnect()
        assert.equal(f.state().taskLiveEditGuards, undefined)
        const reopened = await f.detail()
        assert.equal(reopened.data.item.nodes.find((node) => node.id === 3).onlineReason, '')
        assert.deepEqual(f.task().reward_nodes, [f.graph.start])
    } finally {
        await f.close()
    }
})

test('goal-only editing preserves the active phase and atomic audit while conflicting task progress rejects', async () => {
    const f = await liveTaskFixture()
    try {
        assert.equal((await f.client.call('TaskClientBefore', { task_id: f.taskId, node_id: 3 })).frame.error, 0)
        const operation = {
            taskId: f.taskId,
            status: 'active',
            activeNodes: [3],
            goals: [{ nodeId: 3, index: 0, value: 1 }],
        }
        const preview = await f.preview(operation)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        const before = structuredClone(f.state()),
            requestId = randomUUID()
        f.server.store.db.exec(
            "CREATE TEMP TRIGGER live_task_abort BEFORE INSERT ON admin_operations BEGIN SELECT RAISE(ABORT,'live-task-audit'); END",
        )
        assert.equal((await f.commit(preview.data.token, requestId)).status, 500)
        assert.deepEqual(f.state(), before)
        assert.equal(f.server.admin.gm.find.get(requestId), undefined)
        f.server.store.db.exec('DROP TRIGGER live_task_abort')
        let start = f.client.trace.length
        assert.equal((await f.commit(preview.data.token, requestId)).status, 200)
        await f.client.barrier()
        assert(
            f
                .syncs(start)
                .some((sync) =>
                    sync.tasks.some((row) => row.task_id === f.taskId && row.nodes[0].node_values[0] === 1),
                ),
        )
        assert(!f.syncs(start).some((sync) => sync.del_tasks.includes(f.taskId)))
        assert.equal(f.task().nodes[0].client_before, true)
        assert.equal(f.state().taskEpochs[f.taskId], before.taskEpochs[f.taskId])
        const release = await f.preview({ taskId: f.taskId, release: true })
        assert.equal(release.status, 200, JSON.stringify(release.data))
        start = f.client.trace.length
        assert.equal((await f.commit(release.data.token)).status, 200)
        await f.client.barrier()
        assert.equal(f.task().nodes[0].node_values[0], 0)
        assert.equal(f.task().nodes[0].client_before, true)
        const stale = await f.preview(operation)
        f.edit((state) => {
            state.tasks.find((row) => row.task_id === f.taskId).client_trace = true
        })
        assert.equal((await f.commit(stale.data.token)).status, 409)
    } finally {
        await f.close()
    }
})

test('online task editing rejects unsupported transitions and rechecks scene readiness at commit', async () => {
    const f = await liveTaskFixture()
    try {
        const operation = { taskId: f.taskId, status: 'active', activeNodes: [4], goals: [] }
        assert.equal((await f.preview({ ...operation, status: 'completed' })).status, 409)
        assert.equal(
            (await f.preview({ ...operation, finishedNodes: [...f.task().finish_nodes, f.graph.start] })).status,
            409,
        )
        assert.equal((await f.preview({ ...operation, activeNodes: [f.graph.end] })).status, 409)
        assert.equal((await f.preview({ ...operation, taskId: 106010 })).status, 409)
        const preview = await f.preview(operation)
        assert.equal(preview.status, 200, JSON.stringify(preview.data))
        f.edit((state) => {
            state.world.scene_transition = {
                from_map_id: 101,
                to_map_id: 100,
                command: 256,
                started_at: f.server.game.clock(),
            }
            state.world.client_loaded = false
        })
        const before = structuredClone(f.state())
        assert.equal((await f.commit(preview.data.token)).status, 409)
        assert.deepEqual(f.state(), before)
        assert.match((await f.detail()).data.item.onlineReason, /加载|切图/)
    } finally {
        await f.close()
    }
})
