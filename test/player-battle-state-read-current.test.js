import test from 'node:test'
import assert from 'node:assert/strict'
import { playerIsInBattle, playerBattleRelationTargets } from '../src/player-battle-state.js'
import { managePets, editPet, hasPetDraft } from '../src/roster-draft.js'

test('battle relation queries are read-only and distinguish bound pets from current formation targets', () => {
    const sample = {
        world: { map_id: 100 },
        player: {
            basic_info: { id: 1 },
            group_mgrs: [
                {
                    type: 1,
                    cur_group: 1,
                    groups: [{ id: 1, control: '100', heros: [{ hero_id: '100', pet_id: '0' }] }],
                },
            ],
        },
        pets: [
            { guid: '200', hero_id: '100' },
            { guid: '201', hero_id: '500' },
        ],
        combat: {
            map_id: 100,
            hatred: { players: {}, objects: { 300: { id: '300', target_obj_ids: ['200'], player_obj_ids: [] } } },
        },
    }
    const freeze = (value) => {
        if (value && typeof value === 'object') {
            for (const item of Object.values(value)) freeze(item)
            Object.freeze(value)
        }
        return value
    }
    const state = freeze(structuredClone(sample))
    assert.equal(playerIsInBattle(state), true, 'a bound pet still belongs to its active hero')
    assert.deepEqual([...playerBattleRelationTargets(state)], [], 'formation-only queries retain their narrower scope')
    assert.deepEqual(state, sample)
    const unrelated = structuredClone(sample)
    unrelated.combat.hatred.objects['300'].target_obj_ids = ['201']
    assert.equal(playerIsInBattle(freeze(unrelated)), false)
    const managed = structuredClone(sample),
        base = freeze(managed.pets)
    let copies = 0
    managePets(managed, (value) => {
        copies++
        return structuredClone(value)
    })
    assert.equal(playerIsInBattle(managed), true)
    assert.equal(copies, 0, 'a relation read must not detach the roster')
    assert(hasPetDraft(managed))
    editPet(managed, '200').hero_id = '500'
    assert.equal(playerIsInBattle(managed), false, 'reads see the current edited binding')
    assert.equal(copies, 1, 'only the explicitly edited pet is copied')
    assert.equal(base[0].hero_id, '100')
    assert(hasPetDraft(managed))
})
