import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base),
    graph = new TaskGraphs(tables).get(500013),
    ids = [
        '216172782114383812',
        '216172786409351108',
        '216172790704318404',
        '216172782114383813',
        '216172786409351109',
        '216172790704318405',
    ]
function fixture(name) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
        })
    }
    call('EnterGame', { open_id: 'story-object-point-' + name })
    store.transact(session.id, 0, (s) => {
        // Prepared current task/puzzle checkpoint, not a whole-story replay or
        // proof of earning this progress. No kills or point unlocks are seeded.
        s.tasks = []
        const task = acceptTask(graph, s, 1800000000)
        task.nodes = [makeNode(graph, 3, s)]
        task.nodes[0].client_before = true
        Object.assign(s.world, tables.position(tables.find('world_borthpos', 623201)))
        s.world.points = []
        s.storyCampaign = {
            dungeon_id: 10068,
            group_id: 216,
            difficulty: 1,
            instance_id: 1,
            scenes: [6231, 6232, 6233],
            map_id: 6232,
            completed_scenes: [6231],
            task_ids: tables
                .get('dungeon_task')
                .find((r) => r.dungeonId === 10068)
                .taskIds.split('|')
                .map(Number),
            status: 2,
            stage_conditions: false,
            stage_index: 0,
            start_time: 1800000000,
            initialized_scene: 6232,
            task_context_loaded_map: 6232,
        }
        delete s.combat
        ensureStoryCampaignScene(tables, s, 1800000000)
    })
    call('WorldPointAck')
    return {
        store,
        session,
        call,
        state: () => store.load(session.id).state,
        decode: (id, packets) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload),
    }
}
test('current dormant story groups drain the reported six-GUID batch without admitting or spawning actors', () => {
    const f = fixture('dormant')
    try {
        const before = f.state()
        assert.equal(before.worldObjects['6232:600004'].active, false)
        assert.equal(before.combat.enemyActivations[ids[0]].active, false)
        const packets = f.call('TryCreateWorldObj', { objs: ids })
        assert.deepEqual(f.decode(11234, packets).objs, [])
        assert.deepEqual(
            packets.map((p) => p.id),
            [11234],
            'no actor appearance, health or task pushes',
        )
        assert.deepEqual(f.state().worldObjects, before.worldObjects)
        assert.deepEqual(f.state().combat.enemyActivations, before.combat.enemyActivations)
        assert.deepEqual(f.state().combat.entities, before.combat.entities)
        assert.deepEqual(f.state().tasks, before.tasks)
        assert.equal(f.state().worldObjectAoi?.agents?.[ids[0]], undefined)
        const accepted = f.state()
        assert.throws(
            () => f.call('TryCreateWorldObj', { objs: [ids[0], ((3n << 56n) | (3n << 32n) | 600004n).toString()] }),
            { code: ErrorCode.InvalidTarget },
        )
        assert.deepEqual(f.state(), accepted)
        // Actual task activation remains separate. Showing one source later
        // still admits it; the prior empty response does not cache a rejection.
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects['6232:600004'].active = true
            ensureStoryCampaignScene(tables, s, 1800000000)
        })
        const admitted = f.call('TryCreateWorldObj', { objs: [ids[0], ids[3]] })
        assert.equal(f.decode(11234, admitted).objs.length, 1)
        assert.equal(f.decode(11234, admitted).objs[0].guid, ids[0])
        assert.equal(f.state().worldObjectAoi.agents[ids[0]].active, true)
        assert.equal(f.state().worldObjects['6232:600005'].active, false)
    } finally {
        f.store.close()
    }
})
test('current playable blueprint return accepts the reported9132 without unlocking points or finishing its puzzle', () => {
    const f = fixture('return')
    try {
        f.call('PlayableStart', { u32: 62113 })
        const before = f.state(),
            request = { point_id: 623202, is_stuck: false, client_trans_data: 2, is_keep_playable: true }
        const packets = f.call('WorldPoint', request),
            sync = f.decode(9103, packets)
        assert(packets.some((p) => p.id === 9132))
        assert.equal(sync.cmd, 19)
        assert.equal(sync.client_trans_data, 2)
        assert.deepEqual(f.state().world.pos, tables.position(tables.find('world_borthpos', 623202)).pos)
        assert.deepEqual(f.state().world.points, [])
        assert.deepEqual(f.state().playableRuns[62113], before.playableRuns[62113])
        assert.deepEqual(f.state().tasks, before.tasks)
        const accepted = f.state()
        assert.throws(() => f.call('WorldPoint', { ...request, point_id: 623203 }), { code: ErrorCode.InvalidArgument })
        assert.throws(() => f.call('WorldPoint', { ...request, is_keep_playable: false }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(f.state(), accepted)
        f.call('PlayableCancel', { playId: 62113 })
        const cancelled = f.state()
        assert.throws(() => f.call('WorldPoint', request), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(f.state(), cancelled)
    } finally {
        f.store.close()
    }
})
