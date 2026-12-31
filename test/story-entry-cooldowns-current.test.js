import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { assertDungeonCooldownReset } from './dungeon-entry-cooldown-assertions.js'

function storyFixture(t) {
    const f = petModelFixture('story-entry-cooldown-current')
    t.after(() => f.store.close())
    const pet = f.owned(500001)
    const hero = f.state().player.heros_info.heros[0].guid
    f.call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
    const graph = new TaskGraphs(f.tables).get(900001)
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        s.tasks = [
            {
                task_id: 900001,
                nodes: [makeNode(graph, 3, s)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: true,
                start_time: 1800000000,
            },
        ]
        ;(s.taskEpochs ??= {})[900001] = 1
    })
    const enter = () => f.call('CampaignCreate', { group_id: 230, difficulty: 1 })
    return { f, enter, pet, hero }
}

test('9500 primes the active story party around CutWorld and does not reset on 9506', (t) => {
    const { f, enter, pet, hero } = storyFixture(t)
    const before = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, v, ...args) {
            if (type === this.byId.get(10800).rsp && v.guid === pet.guid) throw Error('story-cooldown-codec')
            return encode.call(this, type, v, ...args)
        }
        assert.throws(enter, /story-cooldown-codec/)
        assert.deepEqual(f.state(), before)
    } finally {
        f.protocol.encode = encode
    }
    const frames = enter()
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const quit = frames.findIndex((p) => p.id === 9103 && decode(p).cmd === 6)
    const task = frames.findIndex((p) => p.id === 9853 && decode(p).new_task_ids?.includes(900002))
    const info = frames.findIndex((p) => p.id === 9505 && decode(p).cur_scene_id === 6242)
    const ack = frames.findIndex((p) => p.id === 9500)
    assert(quit >= 0 && quit < task && task < info && info < ack)
    assert.equal(decode(frames[quit]).map_id, 100)
    assertDungeonCooldownReset(f.protocol, frames, [hero, pet.guid], f.tables, 'CSProtoCampaignCreate', {
        suspended: true,
    })
    const instance = f.state().storyCampaign.instance_id
    const replay = f.call('EnterDungeonScene', { scene_id: 6242 })
    assert(!replay.some((p) => p.id === 10800 || (p.id === 9103 && decode(p).cmd === 6)))
    assert.equal(f.state().storyCampaign.instance_id, instance)
})

test('5987 and 9151 prime only new trial skills without replacing live charges or replaying the reset', (t) => {
    const { f, enter } = storyFixture(t)
    enter()
    const open = () => f.call('TrialGroupChange', { open: true, trial_id: 6242 })
    const read = (frames) =>
        frames.filter((p) => p.id === 10800).map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
    const first = open()
    const trial = f.state().trialGroup.heroes[0]
    const before = read(first)
    assert.deepEqual(
        before.map((r) => r.guid),
        [trial.guid],
    )
    assert(first.findIndex((p) => p.id === 10800) < first.findIndex((p) => p.id === 5988))
    assert(first.findIndex((p) => p.id === 5988) < first.findIndex((p) => p.id === 5987))
    const skill = (rows, id) => rows[0].skill_info.find((s) => s.skill_id === id)
    assert.equal(before[0].skill_info.length, 38)
    assert.equal(skill(before, 19900117), undefined)
    assert.equal(skill(before, 19900114).segment, 3)
    assert.deepEqual(read(open()), [])
    const begin = 1800000000000
    f.call('SkillStart', {
        unit_id: trial.guid,
        skill: { skill_id: 19900114, slot: 0, segment: 2, begin_time: String(begin), cd_time_p: String(begin + 1000) },
        op_time: String(begin),
        verify_info: { op_time: String(begin), battle_index: ((BigInt(f.session.id) << 32n) + 1n).toString() },
    })
    const finish = () => f.call('MapLoadFinish')
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, v, ...args) {
            if (type === this.byId.get(10800).rsp && v.guid === trial.guid) throw Error('loaded-trial-encode')
            return encode.call(this, type, v, ...args)
        }
        assert.throws(finish, /loaded-trial-encode/)
    } finally {
        f.protocol.encode = encode
    }
    const after = read(finish())
    assert.deepEqual(
        after.map((r) => r.guid),
        [trial.guid],
    )
    assert.equal(after[0].skill_info.length, 38)
    assert.equal(skill(after, 19900114).segment, 2)
    assert.equal(skill(after, 19900124).segment, 3)
    assert.deepEqual(
        read(finish()).filter((r) => r.skill_info.length === 38),
        [],
    )
})
