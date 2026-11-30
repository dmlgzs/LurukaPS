import test from 'node:test'
import assert from 'node:assert/strict'
import transfers from '../configs/playable-transfer-points.json' with { type: 'json' }
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('batch-exported current speed challenge return follows its parameterized point for an admitted or retained restartable run', () => {
    const profile = transfers.profiles.find((r) => r.playId === 62070),
        row = profile?.transfers.find((r) => r.pointId === 6225001)
    assert.equal(row?.nodeType, 'PlayableSpeedNode')
    assert.equal(row.parameterSource.name, 'startWorldBirthPosId')
    assert.equal(row.phase, 'fail-or-restart')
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
        state = () => store.load(session.id).state,
        request = { point_id: 6225001, client_trans_data: 2, is_keep_playable: true }
    try {
        call('EnterGame', { open_id: 'batch-speed-return-current' })
        store.transact(session.id, 0, (s) => {
            const graph = new TaskGraphs(tables).get(107016)
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(graph, 41, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1800000000,
                },
            ]
            // Prepare this late-story leaf's actual table prerequisites, not
            // a fresh account with its earlier automatic story chain missing.
            const completed = new Set()
            const prerequisites = (id) => {
                for (const rule of String(tables.find('task', id).unlockcondition ?? '')
                    .split('|')
                    .filter(Boolean)) {
                    const [kind, value] = rule.split('#').map(Number)
                    if (kind === 2004) s.player.basic_info.lv = Math.max(s.player.basic_info.lv, value)
                    if (kind === 2007 && !completed.has(value)) {
                        completed.add(value)
                        prerequisites(value)
                    }
                }
            }
            prerequisites(107016)
            s.taskRecords = [...completed].map((task_id) => ({ task_id, count: 1, time: 1799999900 }))
            const entrance = tables.get('world_borthpos').find((p) => p.cityId === 6225 && p.mainPoint === 1)
            assert(entrance)
            Object.assign(s.world, tables.position(entrance))
            s.world.points = []
            // Prepared server-admitted leaf; not a ride/challenge replay.
            s.playableRuns = {
                62070: { play_id: 62070, map_id: 6225, status: 1, finish_step: 0, sub_datas: [], time: 1800000000 },
            }
        })
        // Settle unrelated automatic acceptance once before observing transport.
        call('WorldTimeSync', { world_time: 0 })
        assert.equal(state().world.map_id, 6225)
        const before = state()
        const packets = call('WorldPoint', request),
            map = packets
                .filter((p) => p.id === 9103)
                .map((p) => protocol.decode(protocol.byId.get(9103).rsp, p.payload))
                .find((r) => r.cmd === 19)
        assert(packets.some((p) => p.id === 9132))
        assert.equal(map?.client_trans_data, 2)
        assert.deepEqual(state().world.pos, tables.position(tables.find('world_borthpos', 6225001)).pos)
        assert.deepEqual(state().world.points, [])
        assert.deepEqual(state().playableRuns, before.playableRuns)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        const accepted = state()
        assert.throws(() => call('WorldPoint', { ...request, is_keep_playable: false }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.throws(() => call('WorldPoint', { ...request, client_trans_data: 1 }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), accepted)
        store.transact(session.id, 0, (s) => {
            s.playableRuns[62070].status = 3
        })
        const missingProof = state()
        assert.throws(() => call('WorldPoint', request), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(state(), missingProof)
        store.transact(session.id, 0, (s) => {
            s.playableFinishes = {
                62070: { play_id: 62070, map_id: 6225, finished_at: 1800000000, score: 0, reward_info: 0 },
            }
        })
        const complete = state()
        call('WorldPoint', request)
        assert.deepEqual(state().playableRuns, complete.playableRuns)
        assert.deepEqual(
            state().playableFinishes,
            complete.playableFinishes,
            'restart return does not claim another clear',
        )
        assert.deepEqual(state().player, complete.player)
        store.transact(session.id, 0, (s) => {
            delete s.playableRuns[62070]
        })
        assert.throws(() => call('WorldPoint', request), { code: ErrorCode.InvalidArgument })
    } finally {
        store.close()
    }
})
