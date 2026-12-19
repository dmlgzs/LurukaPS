import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { petModelEligibility, repairPetModelBindings } from '../src/pet-model-eligibility.js'
import { petData, repairPetProfiles } from '../src/pets.js'
import { reconcileSceneMountState } from '../src/handlers/world.js'

const tables = new Tables(configuration().tables)

test('required model validation clears unsafe normal bindings without deleting assets or altering independent trial formations', () => {
    const definition = tables.find('pet', 500001),
        partial = Object.create(tables)
    assert(petModelEligibility(tables, definition.id).eligible)
    // Deliberately damaged private catalogue: current Tables themselves stay intact.
    // All current species have models, so do not pretend an old missing ID still fails.
    partial.get = (name) =>
        name === 'unit' ? tables.get(name).filter((unit) => unit.id !== definition.unitId) : tables.get(name)
    const pet = { guid: '91', config_id: definition.id, hero_id: '11' },
        normal = { id: 1, heros: [{ hero_id: '11', pet_id: pet.guid }] },
        trial = { id: 0, heros: [{ hero_id: '11', pet_id: pet.guid }] },
        state = {
            pets: [pet],
            player: {
                heros_info: { heros: [{ guid: '11', pet_id: pet.guid }] },
                group_mgrs: [{ type: 1, groups: [normal, trial] }],
            },
        }
    assert.equal(repairPetModelBindings(partial, state), true)
    assert.equal(state.pets.length, 1)
    assert.equal(state.pets[0].config_id, definition.id)
    assert.equal(pet.hero_id, '0')
    assert.equal(normal.heros[0].pet_id, '0')
    assert.equal(state.player.heros_info.heros[0].pet_id, '0')
    assert.equal(trial.heros[0].pet_id, pet.guid)
    const saved = structuredClone(state)
    assert.equal(repairPetModelBindings(partial, state), false)
    assert.deepEqual(state, saved)
})

test('profile preparation keeps earned genomes and labour while preserving current periodic care initialization', () => {
    const pet = petData(tables, 500001, '91', 101, 1001, () => 0),
        state = { pets: [pet], petRevision: 1 },
        earned = structuredClone({ genes: pet.gene_infos, labour: pet.labor_infos, talent: pet.talent_id })
    repairPetProfiles(tables, state, 1800000000)
    const prepared = structuredClone(state)
    assert.equal(repairPetProfiles(tables, state, 1800000000), false)
    assert.deepEqual(state, prepared)
    assert.deepEqual({ genes: pet.gene_infos, labour: pet.labor_infos, talent: pet.talent_id }, earned)
})

test('scene mount policy clears forbidden riding but never uses a missing retired version marker to clear permitted riding', () => {
    const forbidden = tables.get('world_city').find((map) => map.mountAvailable === 0)
    assert(forbidden)
    assert.notEqual(tables.find('world_city', 100).mountAvailable, 0)
    const state = {
        mountRideId: '91',
        world: { map_id: 100, mount: '91', status: 1, status_arg: '91', mount_status: 2 },
    }
    const before = structuredClone(state)
    assert.equal(reconcileSceneMountState(state, tables), false)
    assert.deepEqual(state, before)
    state.world.map_id = forbidden.id
    assert.equal(reconcileSceneMountState(state, tables), true)
    assert.equal(state.world.mount, '0')
    assert.equal(state.world.status, 0)
    assert.equal(state.world.mount_status, 0)
    assert.equal(state.mountRideId, '91', 'selected mount is separate from active riding')
})
