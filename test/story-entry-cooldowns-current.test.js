import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { assertDungeonCooldownReset } from './dungeon-entry-cooldown-assertions.js'

test('9500 primes the active story party around CutWorld and does not reset on 9506', (t) => {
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
    assertDungeonCooldownReset(f.protocol, frames, [hero, pet.guid], f.tables, 'CSProtoCampaignCreate')
    const instance = f.state().storyCampaign.instance_id
    const replay = f.call('EnterDungeonScene', { scene_id: 6242 })
    assert(!replay.some((p) => p.id === 10800 || (p.id === 9103 && decode(p).cmd === 6)))
    assert.equal(f.state().storyCampaign.instance_id, instance)
})
