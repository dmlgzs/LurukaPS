import test from 'node:test'
import assert from 'node:assert/strict'
import { currentTeachingFsmFixture } from './teaching-current-fsm-fixture.js'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { currentMapFormation } from '../src/current-map-member.js'

function damage(f, actor, index, change = -0x7fffffff) {
    return f.call('BattleInfoReduce', {
        base_time: String(1800000000000 + index * 20),
        uint64_dic: [actor],
        battle_info: [{ hurt_info: { from_id: '1', tar_id: '1', hp_change: change, dmg_inc_id: index } }],
    })
}

test('9501 can retry a loaded teaching wipe without a client 9507 or a false clear', (t) => {
    const f = currentTeachingFsmFixture(202)
    t.after(() => f.store.close())
    const before = f.state()
    const [one, two] = currentMapFormation(before).heroes
    damage(f, one.guid, 1)
    assert.equal(f.state().storyCampaign.status, 2)
    f.advanceMs(1000)
    const checkpoint = structuredClone(f.state())
    const packet = f.game.packet
    try {
        f.game.packet = function (name, value, ...args) {
            if (name === 'CSProtoCampaignInfoSync' && value.status === 4) throw Error('story-failure-codec')
            return packet.call(this, name, value, ...args)
        }
        assert.throws(() => damage(f, two.guid, 2), /story-failure-codec/)
        assert.deepEqual(f.state(), checkpoint)
    } finally {
        f.game.packet = packet
    }
    const frames = damage(f, two.guid, 2)
    const failed = f.state()
    assert.equal(failed.storyCampaign.status, 4)
    assert.equal(failed.storyCampaign.end_time, 1800000001)
    const at = frames.findIndex((p) => p.id === 9505)
    assert(at > frames.findIndex((p) => p.id === 10706) && frames.some((p) => p.id === 10706))
    assert.equal(f.protocol.decode(f.protocol.byId.get(9505).rsp, frames[at].payload).status, 4)
    assert.deepEqual(failed.teachingRecords, before.teachingRecords)
    assert.deepEqual(failed.storyCampaign.completed_scenes, [])
    f.advanceMs(1000)
    damage(f, two.guid, 3, 1)
    assert.equal(f.state().player.heros_info.battle_infos.find((r) => r.hero_id === two.guid).hp, 0)
    f.call('CampaignRestart')
    const fresh = f.state().storyCampaign
    assert.equal(fresh.status, 2)
    assert.equal(fresh.instance_id, failed.storyCampaign.instance_id + 1)
    assert.deepEqual(fresh.scenes, [611, 612])
    assert.deepEqual(f.state().teachingRecords, before.teachingRecords)
    f.call('CampaignRestart')
    assert.equal(f.state().storyCampaign.instance_id, fresh.instance_id)
})

test('9501 from a later forced room must not heal a suspended permanent hero', (t) => {
    const f = currentTeachingFsmFixture(202)
    t.after(() => f.store.close())
    const permanent = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail).guid
    const vital = () => f.state().player.heros_info.battle_infos.find((v) => v.hero_id === permanent)
    f.edit((s) => {
        // Start at the first room's completed checkpoint, with an injured
        // permanent hero outside the forced course roster.
        s.storyCampaign.completed_scenes = [611]
        const v = s.player.heros_info.battle_infos.find((v) => v.hero_id === permanent)
        Object.assign(v, { hp: 11, sp: 13, alive_state: 0 })
    })
    f.call('EnterDungeonScene', { scene_id: 612 })
    f.call('TrialGroupChange', { open: true, trial_id: 612 })
    f.call('MultiCampaignPlayerLoaded')
    const actor = f.trialActor(108002)
    f.advanceMs(1000)
    damage(f, actor.guid, 50)
    assert.equal(f.state().storyCampaign.status, 4)
    assert.equal(vital().hp, 11)
    f.call('CampaignRestart')
    assert.equal(f.state().world.map_id, 611)
    assert.deepEqual([vital().hp, vital().sp], [11, 13])
    f.call('TrialGroupChange', { open: true, trial_id: 611 })
    f.call('MultiCampaignPlayerLoaded')
    const fresh = f.state()
    assert(
        currentMapFormation(fresh).heroes.every((h) =>
            fresh.player.heros_info.battle_infos.some((v) => v.hero_id === h.guid && v.alive_state === 0 && v.hp > 0),
        ),
    )
    f.call('CampaignQuit')
    assert.deepEqual([vital().hp, vital().sp], [11, 13])
})

test('loaded task dungeon wipe survives login, ignores late results and retries the current parent once', (t) => {
    const f = petModelFixture('task-wipe-retry')
    t.after(() => f.store.close())
    const graph = new TaskGraphs(f.tables).get(106023)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = [
            {
                task_id: 106023,
                nodes: [makeNode(graph, 5, s)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: true,
                start_time: 1800000000,
            },
        ]
        // Include earlier main-quest receipts so login does not start the prologue.
        s.taskRecords = f.tables
            .get('task')
            .filter((row) => row.type === 1 && row.id < 106023)
            .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
        s.taskEpochs[106023] = 1
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 20001)))
    })
    f.call('CampaignCreate', { group_id: 217, difficulty: 1 })
    f.call('MultiCampaignPlayerLoaded')
    const run = f.state().storyCampaign
    const hero = currentMapFormation(f.state()).control
    damage(f, hero.guid, 1)
    const failed = f.state().storyCampaign
    assert.equal(failed.status, 4)
    const session = {}
    f.call('EnterGame', { open_id: f.name, reconnect: true }, session)
    assert.equal(f.state().storyCampaign.status, 4)
    assert.equal(f.state().world.map_id, run.map_id)
    for (const result of [4, 3]) assert(!f.call('EndDungeonScene', { result }, session).some((p) => p.id === 9505))
    assert.deepEqual(f.state().storyCampaign.completed_scenes, [])
    f.call('CampaignRestart', {}, session)
    assert.equal(f.state().storyCampaign.instance_id, run.instance_id + 1)
    assert.equal(f.state().storyCampaign.status, 2)
    assert(!f.state().storyCampaignClears?.[run.dungeon_id])
    assert(f.state().tasks.some((task) => task.task_id === 106023))
    assert(f.state().player.heros_info.battle_infos.find((r) => r.hero_id === hero.guid).hp > 0)
})
