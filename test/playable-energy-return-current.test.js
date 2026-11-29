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
    protocol = new Protocol(cfg.base)
test('current energy return follows the declared point while running and retained after completion without permanent unlocks', () => {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, r = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'current-energy-return' })
        store.transact(session.id, 0, (s) => {
            // Prepared leaf matching the reported scene; no full-story or puzzle replay.
            s.tasks = []
            const graph = new TaskGraphs(tables).get(500015),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 4, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 623301)))
            s.world.points = []
            s.storyCampaign = {
                dungeon_id: 10068,
                group_id: 216,
                difficulty: 1,
                instance_id: 1,
                scenes: [6231, 6232, 6233],
                map_id: 6233,
                completed_scenes: [6231, 6232],
                task_ids: tables
                    .get('dungeon_task')
                    .find((r) => r.dungeonId === 10068)
                    .taskIds.split('|')
                    .map(Number),
                status: 2,
                stage_conditions: false,
                stage_index: 0,
                start_time: 1800000000,
                initialized_scene: 6233,
                task_context_loaded_map: 6233,
            }
            delete s.combat
            ensureStoryCampaignScene(tables, s, 1800000000)
        })
        call('WorldPointAck')
        call('PlayableStart', { u32: 62115 })
        const request = { point_id: 623303, is_stuck: false, client_trans_data: 1, is_keep_playable: true },
            before = state()
        const frames = call('WorldPoint', request),
            frame = frames.find((p) => p.id === 9103),
            sync = protocol.decode(protocol.byId.get(9103).rsp, frame.payload)
        assert(frames.some((p) => p.id === 9132))
        assert.equal(sync.cmd, 19)
        assert.equal(sync.client_trans_data, 1)
        assert.deepEqual(state().world.pos, tables.position(tables.find('world_borthpos', 623303)).pos)
        assert.deepEqual(state().playableRuns, before.playableRuns)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().world.points, [])
        const accepted = state()
        assert.throws(() => call('WorldPoint', { ...request, point_id: 623302 }), { code: ErrorCode.InvalidArgument })
        assert.throws(() => call('WorldPoint', { ...request, is_keep_playable: false }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), accepted)
        assert.equal(tables.find('playable', 62115).canRestart, 1)
        call('PlayableStep', { playId: 62115, is_step: true, finish_step: tables.find('playable', 62115).stepMax })
        call('PlayableFinish', { playId: 62115, index: 0, score: 0 })
        const completed = state()
        assert.equal(completed.playableRuns[62115].status, 3)
        call('WorldPoint', request)
        assert.deepEqual(state().playableRuns, completed.playableRuns)
        assert.deepEqual(state().playableFinishes, completed.playableFinishes)
        assert.deepEqual(state().tasks, completed.tasks)
        assert.deepEqual(state().world.points, [])
        call('PlayableCancel', { playId: 62115 })
        const cancelled = state()
        assert.throws(() => call('WorldPoint', request), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(state(), cancelled)
    } finally {
        store.close()
    }
})
