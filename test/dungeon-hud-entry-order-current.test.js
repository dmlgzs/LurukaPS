import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { currentTeachingFsmFixture } from './teaching-current-fsm-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'

function assertPreparedBeforeScene(protocol, packets) {
    const decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        entry = packets.findIndex((p) => p.id === 9103 && [49, 256].includes(decode(p).cmd))
    assert(entry >= 0)
    const map = decode(packets[entry]).map_id
    assert(
        packets.slice(0, entry).some((p) => p.id === 9505 && decode(p).cur_scene_id === map && decode(p).status === 2),
    )
    assert(
        !packets.slice(entry + 1).some((p) => p.id === 9505),
        'no1020-triggering duplicate after CutWorld during fresh entry',
    )
}

test('current story admission prepares9505 once before scene selection rather than opening the HUD during load', () => {
    const f = materialServerFixture('dungeon-hud-story-entry-current')
    try {
        const account = f.store.db.prepare('SELECT account_id FROM players').get().account_id
        f.store.transact(account, 0, (s) => {
            // Exact admitted current task leaf; no preceding chapter replay.
            const graph = new TaskGraphs(f.tables).get(107016)
            s.tasks = [
                {
                    task_id: 107016,
                    nodes: [{ ...makeNode(graph, 41, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1800000000,
                },
            ]
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10053)))
        })
        assertPreparedBeforeScene(f.protocol, f.call('CampaignCreate', { group_id: 205, difficulty: 2 }))
        assertPreparedBeforeScene(f.protocol, f.call('EnterDungeonScene', { scene_id: f.state().world.map_id }))
    } finally {
        f.close()
    }
})

test('current teaching admission prepares9505 before CutWorld while existing load and trial formation callbacks remain valid', () => {
    const f = currentTeachingFsmFixture(201)
    try {
        assertPreparedBeforeScene(f.protocol, f.entryPackets)
        assert(f.rosterPackets.length > 0)
        assert(f.loadingPackets.some((p) => p.id === 9509))
    } finally {
        f.store.close()
    }
})
