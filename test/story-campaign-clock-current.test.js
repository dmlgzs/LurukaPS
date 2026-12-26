import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { makeNode, TaskGraphs } from '../src/tasks.js'
import { storyCampaignSnapshot } from '../src/story-campaign.js'
import { endStoryCampaignScene } from '../src/handlers/story-campaign.js'
import { finishStoryClock } from '../src/world-campaign-clock.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('10082 keeps 9505 on the campaign clock after a delayed end confirmation', () => {
    const tables = new Tables(configuration().tables)
    const run = {
        instance_id: 3,
        dungeon_id: 10082,
        task_ids: [900002],
        scenes: [6242],
        completed_scenes: [6242],
        map_id: 6242,
        status: 3,
        start_time: 1797600078,
    }
    const state = {
        world: { map_id: 6242 },
        storyCampaign: run,
        taskRecords: [{ task_id: 900002, count: 1 }],
        storyCampaignClears: { 10082: { count: 1, task_proof: { victory_task_id: 900002, task_ids: [900002] } } },
        worldCampaignClock: { version: 1, map_id: 6242, story_instance: 3, paused_ms: 7672 },
    }
    const c = { tables, state, now: 1797600125, arena_now_ms: 1797600125172 }
    finishStoryClock(c, run)
    const result = storyCampaignSnapshot(state)
    assert.equal(result.real_start_time, 0)
    assert.equal(result.end_time, 1797600117)
    assert.equal(run.end_time, c.now)
    const before = structuredClone(state)
    const sent = []
    endStoryCampaignScene(
        { ...c, now: c.now + 25, pushBefore: (name, value) => sent.push([name, value]) },
        { result: 3 },
    )
    assert.deepEqual(sent, [['CSProtoCampaignInfoSync', result]])
    assert.deepEqual(state, before)
})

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
        const failed = f.call('EndDungeonScene', { result: 4 })
        const info = f.protocol.decode(f.protocol.byId.get(9505).rsp, failed.find((p) => p.id === 9505).payload)
        assert.equal(info.status, 4)
        assert.equal(info.end_time - info.start_time, 39)
        assert.equal(f.state().storyCampaign.end_time, Math.floor(now / 1000))
        const returned = clock(f.call('CampaignQuit'))
        assert.equal(returned.total_paused_ms, '0')
        assert.equal(returned.now_ms, String(now))
        assert.equal(f.state().storyCampaignClears?.[31720], undefined)
    } finally {
        f.store.close()
    }
})
