import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { repairEmptyCampaignRuntime } from '../src/campaign-runtime.js'
import { forkNpcArenaRuntime } from '../src/npc-kibo-service.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current107016/41 enters205/2 after repairing only the empty tick artifact and preserves real dungeon admission', () => {
    assert.deepEqual(
        forkNpcArenaRuntime({}),
        {},
        'an idle memory fork must not manufacture either dungeon or combat state',
    )
    const arena = { multiCampaign: {}, combat: { npcDuel: { map_id: 100 } } }
    assert.equal(
        repairEmptyCampaignRuntime(arena),
        false,
        'an arena with a damaged context requires its own recovery, not implicit exit',
    )
    assert(Object.hasOwn(arena, 'multiCampaign'))
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'campaign-empty-runtime-current' })
        store.transact(session.id, 0, (s) => {
            // Current reported task leaf, prepared directly; no chapter replay.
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
            s.taskRecords = [{ task_id: 500018, count: 1, time: 1799999900 }]
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10053)))
            delete s.storyCampaign
            // A nonempty run must still block another dungeon.
            s.multiCampaign = { dungeon_id: 300, status: 2, map_id: 300 }
        })
        const occupied = state()
        assert.throws(() => call('CampaignCreate', { group_id: 205, difficulty: 2 }), /Another dungeon is active/)
        assert.deepEqual(state(), occupied)
        store.transact(session.id, 0, (s) => {
            s.multiCampaign = {}
        })
        const before = state(),
            packets = call('CampaignCreate', { group_id: 205, difficulty: 2 })
        assert(packets.some((p) => p.id === 9500))
        assert.equal(state().storyCampaign.dungeon_id, 10031)
        assert.equal(state().world.map_id, 6224)
        assert(!Object.hasOwn(state(), 'multiCampaign'))
        assert.deepEqual(
            state().taskRecords.find((row) => row.task_id === 500018),
            before.taskRecords.find((row) => row.task_id === 500018),
        )
        assert.deepEqual(state().player.sbag_infos, before.player.sbag_infos)
        assert(state().tasks.some((row) => row.task_id === 104001))
        const active = state()
        assert.throws(() => call('CampaignCreate', { group_id: 205, difficulty: 2 }), /Another dungeon is active/)
        assert.deepEqual(state(), active, 'a real active story campaign is not silently replaced')
    } finally {
        store.close()
    }
})
