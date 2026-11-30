import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { currentCampaignTaskTransferPoint } from '../src/world-point-access.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current10031 task104003 admits6224002 only as its active stage point, without unlocking or skipping progression', () => {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'campaign-task-point-current' })
        store.transact(session.id, 0, (s) => {
            const graphs = new TaskGraphs(tables)
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(graphs.get(107016), 41, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1800000000,
                },
            ]
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10053)))
        })
        call('CampaignCreate', { group_id: 205, difficulty: 2 })
        store.transact(session.id, 0, (s) => {
            const graph = new TaskGraphs(tables).get(104003)
            s.tasks = s.tasks.filter((task) => !s.storyCampaign.task_ids.includes(task.task_id))
            s.tasks.push({
                task_id: 104003,
                nodes: [{ ...makeNode(graph, 6, s), client_before: true }],
                finish_nodes: [2, 3, 5, 4],
                reward_nodes: [],
                start_time: 1800000000,
            })
            s.taskRecords.push(...[104001, 104002, 104013].map((task_id) => ({ task_id, count: 1, time: 1800000000 })))
            s.world.points = []
        })
        const point = tables.find('world_borthpos', 6224002),
            future = tables.find('world_borthpos', 6224003),
            before = state()
        assert.equal(currentCampaignTaskTransferPoint(tables, before, point), point)
        assert.equal(currentCampaignTaskTransferPoint(tables, before, future), null, 'next task stage is not admitted')
        assert.throws(
            () => call('WorldPoint', { point_id: future.id }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(state(), before)
        const packets = call('WorldPoint', { point_id: point.id }),
            transfer = packets
                .filter((packet) => packet.id === 9103)
                .map((packet) => protocol.decode(protocol.byId.get(9103).rsp, packet.payload))
                .find((r) => r.cmd === 19)
        assert(packets.some((packet) => packet.id === 9132))
        assert.equal(transfer?.map_id, 6224)
        assert.deepEqual(state().world.pos, tables.position(point).pos)
        assert.deepEqual(state().world.points, [])
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().taskRecords, before.taskRecords)
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(state().storyCampaign.instance_id, before.storyCampaign.instance_id)
        assert.equal(state().worldPointRewardRevision, before.worldPointRewardRevision)
        const ended = state()
        ended.storyCampaign.status = 3
        assert.equal(
            currentCampaignTaskTransferPoint(tables, ended, point),
            null,
            'completed runs do not grant stage permission',
        )
        const elsewhere = state()
        elsewhere.world.map_id = 6228
        assert.equal(currentCampaignTaskTransferPoint(tables, elsewhere, point), null)
    } finally {
        store.close()
    }
})
