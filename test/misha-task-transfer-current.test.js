import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { taskActions } from '../src/task-scenes.js'
import { deliveryKey } from '../src/task-delivery.js'
import { worldPositionPayload } from '../src/world-position-payload.js'
import { currentWorldPlayer } from '../src/current-world-player.js'

test('current Misha500001/6 transfers in place between its continuous stories without replaying scene objects or clearing task authority', () => {
    const f = achievementFixture('misha-task-transfer-current'),
        now = 1800000000,
        graphs = new TaskGraphs(f.tables),
        graph = graphs.get(500001),
        parent = graphs.get(106023),
        task = () => f.state().tasks.find((t) => t.task_id === 500001),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20001)))
            s.tasks = [
                {
                    task_id: 106023,
                    nodes: [{ ...makeNode(parent, 5, s), client_before: true }],
                    finish_nodes: [1, 3, 13],
                    reward_nodes: [],
                    start_time: now,
                    client_trace: true,
                },
            ]
        })
        f.call('CampaignCreate', { group_id: 217, difficulty: 1 })
        assert.equal(f.state().world.map_id, 6209)
        assert.equal(f.state().storyCampaign.dungeon_id, 10069)
        f.store.transact(f.session.id, 0, (s) => {
            const current = s.tasks.find((t) => t.task_id === 500001)
            assert(current)
            current.nodes = [{ ...makeNode(graph, 6, s), client_before: true }]
            current.finish_nodes = [2, 12, 3, 13, 4, 5]
            current.client_trace = true
            // An admitted current node checkpoint, not a replay of the earlier
            // scenes/stories. The real condition report below still executes.
            s.world.pos = { x: 678, y: 1504, z: 5743 }
            s.world.points = []
        })
        const npcId =
            graph.nodes.get(6).__type_TaskConditionNodeData.conditionList[0].__type_TaskConditionBaseData
                .__type_TaskCondActiveNPCTriggerData.createNpcId
        f.call('ClientBehaviourRecord', { key: 2519, args: [npcId, 500001, 6, 0, 1] })
        f.call('TaskClientCondAfter', { task_id: 500001, node_id: 6, indexes: [0] })
        assert.deepEqual(task().nodes[0].node_values, [1])
        assert.deepEqual(task().nodes[0].client_cond_after, [true])
        const after = taskActions(graph.nodes.get(6), 'after')
        assert.equal(after[0].__type_TaskOpenStoryData.storyId, 101589)
        assert.equal(after[1].__type_TaskTransferBaseData.transferPointId, 6209002)
        assert.equal(after[2].__type_TaskOpenStoryData.storyId, 5101180)
        const point = f.tables.find('world_borthpos', 6209002),
            destination = f.tables.position(point),
            request = { point_id: point.id, client_trans_data: 314159, is_keep_playable: true },
            before = f.state(),
            disk = sql(),
            encode = f.protocol.encode,
            world = f.protocol.byName.get('CSProtoWorldMapSync')
        const objectCount = Object.keys(before.worldObjects).filter((k) => k.startsWith('6209:')).length
        assert(objectCount > 0, 'the campaign has real object state that must not be replayed by a local transfer')
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === world.rsp && value.cmd === 19 && value.client_trans_data === request.client_trans_data) {
                intercepted = true
                throw Error('misha-position-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.call('WorldPoint', request), /misha-position-codec/)
            assert(intercepted)
            assert.deepEqual(f.state(), before)
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const packets = f.call('WorldPoint', request),
            poses = packets.filter((p) => p.id === world.id).map(decode),
            pose = poses.find((p) => p.cmd === 19),
            player = pose.map_info.players.find((p) => p.player_id === f.session.id)
        assert.equal(poses.length, 1)
        assert.equal(pose.map_id, 6209)
        assert.equal(pose.client_trans_data, request.client_trans_data)
        assert.deepEqual(pose.map_info.objs, [])
        assert(player.group === null || player.group === undefined, 'a local pose does not rebuild formation actors')
        assert.equal(player.move.at(-1).move_status, 1)
        assert.deepEqual(player.move.at(-1).pos, destination.pos)
        assert(packets.findIndex((p) => p.id === world.id) < packets.findIndex((p) => p.id === 9132))
        const moved = f.state(),
            key = deliveryKey(moved, 500001, 6, 0)
        assert.equal(moved.taskEvents[key], 1, 'the accepted NPC witness survives the in-place transfer')
        assert.deepEqual(moved.tasks, before.tasks)
        assert.deepEqual(moved.worldObjects, before.worldObjects)
        assert.deepEqual(moved.player, before.player)
        assert.deepEqual(moved.combat, before.combat)
        assert.deepEqual(moved.world.points, [])
        assert.equal(moved.storyCampaign.instance_id, before.storyCampaign.instance_id)
        assert.deepEqual(moved.world.pos, destination.pos)
        const rotated = structuredClone(moved),
            negative = f.tables.get('world_borthpos').find((p) => Number(p.borthPoint.split('|')[4]) < 0)
        assert(negative)
        Object.assign(rotated.world, f.tables.position(negative))
        const minimal = worldPositionPayload({ state: rotated, id: f.session.id, now }),
            oldPlayer = currentWorldPlayer(f.tables, rotated, f.session.id, now),
            oldWire = f.protocol.decode(
                world.rsp,
                f.protocol.encode(world.rsp, {
                    map_info: { players: [oldPlayer] },
                }),
            ),
            minimalWire = f.protocol.decode(world.rsp, f.protocol.encode(world.rsp, minimal))
        assert.equal(
            minimalWire.map_info.players[0].move[0].angle,
            oldWire.map_info.players[0].move[0].angle,
            'the shared pose builder preserves current negative-table rotation wire bits',
        )
        // Client completion after its remaining5101180 story uses the real
        // After callback. The transfer itself never advances or completes it.
        f.call('TaskClientAfter', { task_id: 500001, node_id: 6 })
        assert(task().finish_nodes.includes(6))
        assert(task().nodes.some((n) => n.node_id === 7))
        assert(
            f
                .state()
                .tasks.find((t) => t.task_id === 106023)
                .nodes.some((n) => n.node_id === 5),
        )
    } finally {
        f.store.close()
    }
})
