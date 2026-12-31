import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { combatState } from '../src/combat-state.js'

function seedLife(state, guid) {
    const battle = combatState(state, 1800000000)
    battle.friendlyPets = {
        [guid]: { version: 1, uuid: guid, hp: 192, max_hp: 1500, alive_state: 0, duration: 30, remaining: 0 },
    }
    battle.petSp = { [guid]: 37 }
    battle.entities['999'] = { uuid: '999', sp: 79 }
}

function checkEntry(f, packets, guid) {
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const cut = packets.findIndex((p) => p.id === 9103 && decode(p).cmd === 256)
    assert(cut > 0)
    for (const phase of [packets.slice(0, cut), packets.slice(cut + 1)]) {
        const pet = phase
            .filter((p) => p.id === 10009)
            .flatMap((p) => decode(p).infos)
            .find((r) => r.uuid === guid)
        assert.deepEqual([pet?.hp, pet?.sp, pet?.alive_state], [192, 37, 0])
    }
    const combat = f.state().combat
    assert.equal(combat.friendlyPets[guid].hp, 192)
    assert.equal(combat.petSp[guid], 37)
    assert.equal(combat.entities['999'], undefined)
}

test('9500 preserves the permanent pet during a regular story admission without restoring the old encounter', (t) => {
    const f = petModelFixture('story-entry-pet-life')
    t.after(() => f.store.close())
    const pet = f.owned(500001)
    const hero = f.state().player.heros_info.heros[0].guid
    f.call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
    const graph = new TaskGraphs(f.tables).get(404002)
    f.store.transact(f.session.id, 0, (s) => {
        Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)))
        s.tasks = [
            {
                task_id: 404002,
                nodes: [makeNode(graph, 5, s)],
                finish_nodes: [],
                reward_nodes: [],
                client_trace: true,
                start_time: 1800000000,
            },
        ]
        ;(s.taskEpochs ??= {})[404002] = 1
        seedLife(s, pet.guid)
    })
    const packets = f.call('CampaignCreate', { group_id: 905, difficulty: 1 })
    assert.equal(f.state().world.map_id, 101002)
    checkEntry(f, packets, pet.guid)
    f.call('CampaignQuit')
    assert.equal(f.state().combat.friendlyPets[pet.guid].hp, 192)
    assert.equal(f.state().combat.petSp[pet.guid], 37)
})

test('9510 carries the actual bound pet through a material entry and preserves explicit zero SP over a stale entity', (t) => {
    const f = materialServerFixture('material-entry-pet-life')
    t.after(() => f.close())
    f.call('GMCommand', { command: Buffer.from('give 5 500001 1').toString('base64') })
    const state = f.state(),
        hero = state.player.heros_info.heros.find((h) => h.type === 1),
        pet = state.pets.find((p) => p.config_id === 500001)
    f.call('WearPet', { hero_guid: hero.guid, pet_guid: pet.guid })
    f.store.transact(state.player.basic_info.id, 0, (s) => {
        seedLife(s, pet.guid)
        s.combat.entities[pet.guid] = { uuid: pet.guid, sp: 92 }
        s.combat.petSp[pet.guid] = 0
    })
    const packets = f.begin(30101)
    const infos = packets
        .filter((p) => p.id === 10009)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).infos)
    const values = infos.filter((x) => x.uuid === pet.guid).map((x) => [x.hp, x.sp])
    assert.deepEqual(values, [
        [192, 0],
        [192, 0],
    ])
    assert.equal(f.state().combat.petSp[pet.guid], 0)
    assert.equal(f.state().combat.entities['999'], undefined)
})
