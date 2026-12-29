import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { makeNode, TaskGraphs } from '../src/tasks.js'
import { storyCampaignSnapshot } from '../src/story-campaign.js'
import { endStoryCampaignScene } from '../src/handlers/story-campaign.js'
import { finishStoryClock } from '../src/world-campaign-clock.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

function enterWaveTrial(f) {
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
    })
    return f.call('CampaignCreate', { group_id: 380, difficulty: 1 })
}

test('9503 wave trial keeps the downed pet on its own recovery clock through world loading', (t) => {
    const f = petModelFixture('trial-pet-return')
    t.after(() => f.store.close())
    let now = 1800000000000
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    const id = f.owned(500001).guid
    const m = f.state().player.group_mgrs.find((row) => row.type === 1)
    const hero = m.groups.find((g) => g.id === m.cur_group).control
    f.call('WearPet', { hero_guid: hero, pet_guid: id })
    enterWaveTrial(f)
    f.call('MapLoadFinish')
    f.store.transact(f.session.id, 0, (s) => {
        s.world.pos = { ...s.worldObjects['6501:3'].pos }
    })
    f.call('WorldObjInteract', {
        objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 1, complete: true } } }],
    })
    const enemy = Object.values(f.state().combat.entities).find((e) => e.object_id === 5 && e.hp > 0)
    const petLife = () => f.state().combat?.friendlyPets?.[id]
    now += 1000
    f.call('BattleInfoReduce', {
        base_time: String(now),
        uint64_dic: [enemy.uuid, id],
        battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', dmg_inc_id: 1, hp_change: -1000000 } }],
    })
    assert.equal(petLife().alive_state, 1)
    const duration = petLife().duration
    now += 6000
    const frames = f.call('CampaignQuit')
    assert.equal(f.state().world.map_id, 100)
    assert.equal(f.state().storyCampaignClears?.[31720], undefined)
    assert.equal(petLife()?.remaining, duration - 6)
    assert.equal(petLife().clock.running, false)
    const statuses = frames
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
        .filter((v) => v.uuid === id)
    assert.deepEqual(
        statuses.map((v) => v.alive_state),
        [1, 1],
    )
    now += 45000
    f.call('MapLoadFinish')
    assert.equal(petLife().remaining, duration - 6)
    assert(petLife().clock.running)
    now += (duration - 6) * 1000
    f.game.tick(f.session.id, f.session)
    assert.equal(petLife().alive_state, 0)
    assert.equal(petLife().hp, petLife().max_hp)
})

test('380 partial kills keep the current wave until the last enemy dies', (t) => {
    const f = petModelFixture('trial-partial-deaths')
    t.after(() => f.store.close())
    let now = 1800000000000
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    enterWaveTrial(f)
    f.call('MapLoadFinish')
    f.store.transact(f.session.id, 0, (s) => {
        s.world.pos = { ...s.worldObjects['6501:3'].pos }
    })
    f.call('WorldObjInteract', {
        objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 1, complete: true } } }],
    })
    const before = f.state(),
        initial = before.worldObjects['6501:5'].expand_data.battle_group.monsters
    const hit = (slots) => ({
        base_time: String(++now),
        uint64_dic: [before.player.heros_info.heros[0].guid, ...slots.map((i) => initial[i].uid)],
        battle_info: slots.map((i, n) => ({
            hurt_info: { from_id: '1', tar_id: String(n + 2), hp_change: -initial[i].hp },
        })),
    })
    const changes = (frames) =>
        frames.filter((p) => p.id === 9103).map((p) => f.protocol.decode(f.protocol.byId.get(9103).rsp, p.payload))
    const pair = hit([1, 4]),
        frames = f.call('BattleInfoReduce', pair),
        delta = changes(frames)
    assert.deepEqual(
        delta.map((x) => x.cmd),
        [4],
    )
    assert.deepEqual(
        delta[0].map_info.objs.map((o) => o.obj_id),
        [5],
    )
    assert(!frames.some((p) => p.id === 9505))
    const remaining = [0, 2, 3, 5],
        state = f.state(),
        group = state.worldObjects['6501:5'].expand_data.battle_group
    assert.deepEqual(delta[0].map_info.objs[0].expand_data.battle_group.world_indexes, remaining)
    assert.deepEqual(group.world_indexes, remaining)
    assert.deepEqual(
        group.monsters.map((m) => m.hp),
        initial.map((m, i) => (remaining.includes(i) ? m.hp : 0)),
    )
    assert.deepEqual(state.storyCampaign.scene_objects.find((o) => o.obj_id === 5).expand_data.battle_group, group)
    assert.equal(state.storyCampaign.stage_index, 1)
    assert.equal(state.worldObjects['6501:6'].active, false)
    assert.deepEqual(changes(f.call('BattleInfoReduce', pair)), [])
    const next = f.call('BattleInfoReduce', hit(remaining))
    const info = f.protocol.decode(f.protocol.byId.get(9505).rsp, next.find((p) => p.id === 9505).payload)
    assert.deepEqual(info.scene_datas[0].objs, [])
    assert.equal(info.scene_datas[0].cur_step, 1)
    const objects = changes(next)[0].map_info.objs
    assert.equal(objects.find((o) => o.obj_id === 5).complete, true)
    assert.equal(objects.find((o) => o.obj_id === 6).active, true)
    assert.deepEqual(
        changes(next).map((x) => x.cmd),
        [47],
    )
    // All three waves belong to finish_con_intlist_1. Only the active
    // group changes until all three are defeated.
    assert.equal(f.state().storyCampaign.stage_index, 1)
    assert.equal(f.state().worldObjects['6501:5'].complete, true)
    assert.equal(f.state().worldObjects['6501:6'].active, true)
    assert.equal(f.state().worldObjects['6501:7'].active, false)
})

test('3009 stops a started wave trial without a clear and 9501 restores the formation', () => {
    const f = petModelFixture('trial-formation-defeat')
    let now = 1800000000000
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    try {
        enterWaveTrial(f)
        f.call('MapLoadFinish')
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = { ...s.worldObjects['6501:3'].pos }
        })
        f.call('WorldObjInteract', {
            objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 1, complete: true } } }],
        })
        const state = f.state()
        const enemy = Object.values(state.combat.entities).find((e) => e.object_id === 5 && e.hp > 0)
        const hero = state.player.heros_info.heros[0].guid
        now += 3000
        const hurt = () =>
            f.call('BattleInfoReduce', {
                base_time: String(now),
                uint64_dic: [enemy.uuid, hero],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -99999, dmg_inc_id: 1 } }],
            })
        const packets = hurt()
        const failure = f.protocol.decode(f.protocol.byId.get(9505).rsp, packets.find((p) => p.id === 9505).payload)
        assert.equal(failure.status, 4)
        assert.equal(Number(failure.total_elapse_time), 3)
        const failed = f.state().storyCampaign
        assert.equal(failed.wave_timeout_at_ms, undefined)
        assert.equal(failed.wave_end_ms, now)
        now += 9000
        assert(!hurt().some((p) => p.id === 9505))
        f.call('EndDungeonScene', { result: 4 })
        assert.deepEqual(f.state().storyCampaign, failed)
        assert.equal(f.state().storyCampaignClears?.[31720], undefined)
        f.call('CampaignRestart')
        const restarted = f.state()
        assert.equal(restarted.storyCampaign.status, 2)
        assert.equal(restarted.storyCampaign.wave_start_ms, undefined)
        assert(restarted.player.heros_info.battle_infos.find((r) => r.hero_id === hero).hp > 0)
    } finally {
        f.store.close()
    }
})

test('380 starts only on investigation, excludes pause, rejects the deadline hit and resets on restart', () => {
    const f = petModelFixture('trial-first-wave-timeout')
    let now = 1800000000000
    f.game.clock = () => Math.floor(now / 1000)
    f.game.arenaClockMs = () => now
    const tick = () => f.game.tick(f.session.id, f.session)
    const info = (packets) =>
        f.protocol.decode(f.protocol.byId.get(9505).rsp, packets.find((p) => p.id === 9505).payload)
    const pause = (operate) => f.call('GamePause', { operate, game_time: String(now) })
    const start = () => {
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = { ...s.worldObjects['6501:3'].pos }
        })
        f.call('WorldObjInteract', {
            objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 1, complete: true } } }],
        })
        assert.equal(f.state().storyCampaign.stage_index, 1)
        assert.equal(f.state().worldObjects['6501:5'].active, true)
    }
    try {
        const entering = enterWaveTrial(f)
        assert.equal(info(entering).real_start_time, 0)
        f.call('MapLoadFinish')
        now += 370000
        tick()
        assert.equal(f.state().storyCampaign.status, 2)
        assert.equal(f.state().storyCampaign.wave_deadline_ms, undefined)
        start()
        const run = f.state().storyCampaign
        assert.equal(run.wave_deadline_ms, now + 360000)
        now += 350000
        pause(true)
        now += 34000
        tick()
        assert.equal(f.state().storyCampaign.status, 2)
        const resumed = info(f.call('StartDungeonClientOk'))
        assert.equal(resumed.real_start_time, run.wave_start_ms / 1000)
        assert.equal(Number(resumed.total_elapse_time), 350)
        pause(false)
        now += 9999
        tick()
        const s = f.state()
        assert.equal(s.storyCampaign.status, 2)
        const target = Object.values(s.combat.entities).find((e) => e.object_id === 5 && e.hp > 0)
        const hit = () =>
            f.call('BattleInfoReduce', {
                base_time: String(now),
                uint64_dic: [s.player.heros_info.heros[0].guid, target.uuid],
                battle_info: [
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            hp_change: -target.hp,
                            dmg_inc_id: 1,
                            verify_info: { op_time: '0' },
                        },
                    },
                ],
            })
        now++
        const failed = info(hit())
        assert.equal(failed.status, 4)
        assert.equal(Number(failed.total_elapse_time), 360)
        assert.equal(failed.end_time, run.wave_deadline_ms / 1000)
        assert.equal(f.state().storyCampaign.wave_timeout_at_ms, now)
        assert.deepEqual(f.state().combat.entities, s.combat.entities)
        assert(!hit().some((p) => p.id === 9505))
        assert.equal(f.state().storyCampaignClears?.[31720], undefined)
        f.call('CampaignRestart')
        assert.equal(f.state().storyCampaign.instance_id, run.instance_id + 1)
        assert.equal(f.state().storyCampaign.wave_deadline_ms, undefined)
        f.call('MapLoadFinish')
        start()
        now += 361000
        const idleFailure = info(tick())
        assert.equal(idleFailure.status, 4)
        assert.equal(Number(idleFailure.total_elapse_time), 360)
        assert.equal(f.state().storyCampaign.wave_timeout_at_ms, now - 1000)
        assert(!tick().some((p) => p.id === 9505))
        assert.equal(f.state().storyCampaignClears?.[31720], undefined)
    } finally {
        f.store.close()
    }
})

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
