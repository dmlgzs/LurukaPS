import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { makeNode, TaskGraphs } from '../src/tasks.js'

test('380 trial sends 9205 on entry and preserves only the same attempt across pause and loading', () => {
    const f = petModelFixture('trial-clock')
    let now = 1800000000000
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    const clock = (packets) =>
        packets
            .filter((p) => p.id === 9205)
            .map((p) => f.protocol.decode('cs.SCPausableClockSync', p.payload))
            .findLast((row) => row.name === 'campaign')
    const pause = (operate, time = now) => clock(f.call('GamePause', { operate, game_time: String(time) }))
    try {
        const task = new TaskGraphs(f.tables).get(400202)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 50
            s.tasks = [
                {
                    task_id: 400202,
                    nodes: [makeNode(task, 6, s)],
                    finish_nodes: [3],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1,
                },
            ]
            s.taskRecords = [{ task_id: 400201, count: 1, time: 1 }]
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10001)))
            s.worldCampaignClock = { version: 1, map_id: 100, paused_ms: 161240 }
        })
        const enter = f.call('CampaignCreate', { group_id: 380, difficulty: 1 })
        assert.equal(f.state().world.map_id, 6501)
        assert(enter.findIndex((p) => p.id === 9103) < enter.findIndex((p) => p.id === 9205))
        assert.equal(clock(enter).total_paused_ms, '0')
        assert.equal(clock(enter).now_ms, String(now))
        now += 38235
        const stopped = pause(true)
        assert.equal(stopped.paused, true)
        now += 7672
        const loaded = clock(f.call('MapLoadFinish'))
        assert.equal(loaded.now_ms, stopped.now_ms)
        assert.equal(loaded.total_paused_ms, '7672')
        assert.equal(pause(false, now - 9000).paused, true)
        const resumed = pause(false)
        assert.equal(resumed.paused, false)
        assert.equal(resumed.now_ms, stopped.now_ms)
        now += 800
        assert.equal(clock(f.call('MapLoadFinish')).now_ms, String(now - 7672))
        const returned = clock(f.call('CampaignQuit'))
        assert.equal(returned.total_paused_ms, '0')
        assert.equal(returned.now_ms, String(now))
        assert.equal(f.state().storyCampaignClears?.[31720], undefined)
    } finally {
        f.store.close()
    }
})
