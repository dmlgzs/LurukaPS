import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { combatState } from '../src/combat-state.js'

test('9506 carries the injured permanent pet into the next story scene without importing the previous encounter', (t) => {
    const f = petModelFixture('story-scene-party-current')
    t.after(() => f.store.close())
    const pet = f.owned(500024)
    const hero = f.state().player.heros_info.heros.find((h) => h.type === 1)
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
    const graph = new TaskGraphs(f.tables).get(107016)
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    edit((s) => {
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
    f.call('CampaignCreate', { group_id: 205, difficulty: 2 })
    const [first, next] = f.state().storyCampaign.scenes
    assert.deepEqual([first, next], [6224, 6228])
    edit((s) => {
        const b = combatState(s, 1800000000)
        b.petSp = { [pet.guid]: 29 }
        b.friendlyPets = {
            [pet.guid]: {
                version: 1,
                uuid: pet.guid,
                hp: 192,
                max_hp: 1500,
                alive_state: 0,
                duration: 30,
                remaining: 0,
            },
        }
        b.entities['999'] = { uuid: '999', sp: 1 }
    })
    const enter = () => f.call('EnterDungeonScene', { scene_id: next, point_id: 0 })
    assert.throws(enter, /Previous story dungeon scene is not complete/)
    assert.equal(f.state().combat.petSp[pet.guid], 29)
    edit((s) => {
        s.storyCampaign.completed_scenes.push(first)
        s.storyCampaign.loading_complete_at = 1800000000
        s.storyCampaign.task_context_loaded_map = first
    })
    const frames = enter()
    const { combat, world, storyCampaign } = f.state()
    assert.equal(world.map_id, next)
    assert.equal(storyCampaign.initialized_scene, next)
    assert.equal(storyCampaign.loading_complete_at, undefined)
    assert.equal(storyCampaign.task_context_loaded_map, undefined)
    assert.deepEqual(storyCampaign.completed_scenes, [first])
    assert.equal(combat.map_id, next)
    assert.equal(combat.entities['999'], undefined)
    assert.equal(combat.friendlyPets?.[pet.guid]?.hp, 192)
    assert.equal(combat.petSp[pet.guid], 29)
    const info = frames
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
        .find((row) => row.uuid === pet.guid)
    assert.deepEqual([info?.hp, info?.sp], [192, 29])
    const infoIndex = frames.findIndex((p) => p.id === 9505)
    assert(infoIndex >= 0 && infoIndex < frames.findIndex((p) => p.id === 9103))
    enter()
    assert.equal(f.state().combat.runtimeEpoch, combat.runtimeEpoch)
})
