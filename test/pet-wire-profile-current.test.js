import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { createPets, repairPetProfiles } from '../src/pets.js'
import { ownedWirePet, restoreWirePet } from '../src/pet-wire-profile.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { permanentPets, petStateAchievementValue } from '../src/pet-state-achievements.js'
import { planGeneFruit } from '../src/pet-gene-fruit.js'

test('boxed wire pet becomes permanent on login, restores usable DNA slots and keeps counters and identity', () => {
    const tables = new Tables(configuration().tables)
    const s = seedPlayer(tables, 1, 'import-legacy-pet')
    const [pet] = createPets(tables, s, 500072, 1, 1001, () => 0)
    const ids = [532049, 533008, 533076, 533029, 533079, 533062, 533014, 533089]
    const wire = {
        ...pet,
        type: 0,
        mutation_times: 18,
        gene_state: 8,
        gene_infos: ids.map((gene_id, i) => ({ pos: i + 1, gene_id, gene_lv: 0 })).reverse(),
    }
    const before = structuredClone(wire)
    assert(ownedWirePet(wire, 1))
    assert(!ownedWirePet(wire, 2))
    assert(!ownedWirePet({ ...wire, type: 2 }, 1))
    assert(!ownedWirePet({ ...wire, abyss: true }, 1))
    const imported = { ...wire }
    restoreWirePet(tables, imported)
    assert.deepEqual(wire, before)
    assert.deepEqual(
        imported.gene_infos.map((g) => g.gene_id),
        ids,
    )
    assert(imported.gene_infos.every((g) => g.gene_lv === 1))
    Object.assign(pet, wire)
    assert(!permanentPets(tables, s, new Map()).has(pet.guid))
    assert(repairPetProfiles(tables, s, 1800000000))
    assert(permanentPets(tables, s, new Map()).has(wire.guid))
    assert.equal(petStateAchievementValue(tables, s, [16021, 50]), 18)
    assert.deepEqual(pet.gene_infos, imported.gene_infos)
    const plan = planGeneFruit(tables, s, pet, { item_id: 1750038, slot_pos: 5 })
    assert.equal(plan.genes[4].gene_id, 533011)
    assert.equal(pet.gene_infos[4].gene_id, 533079)
    const revision = s.petRevision
    repairPetProfiles(tables, s, 1800000000)
    assert.equal(s.petRevision, revision)
    const profile = petSyncPresentation(tables, s, { pet_infos: { pets: [pet] } }, undefined, { profilesOnly: true })
        .pet_infos.pets[0]
    assert.equal(profile.type, 0)
    assert.equal(pet.type, 1)
    assert.equal(profile.mutation_times, 18)
    const mixed = {
        ...wire,
        gene_infos: [
            { pos: 1, gene_id: 532049, gene_lv: 9 },
            { pos: 2, gene_id: 999999999, gene_lv: 0 },
        ],
    }
    restoreWirePet(tables, mixed)
    assert.deepEqual(
        mixed.gene_infos.map((g) => g.gene_lv),
        [9, 0],
    )
})
