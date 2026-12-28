import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { createPets, createCustomizedPets, repairPetProfiles } from '../src/pets.js'
import { ownedWirePet, restoreWirePet } from '../src/pet-wire-profile.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { permanentPets, petStateAchievementValue } from '../src/pet-state-achievements.js'
import { planGeneFruit } from '../src/pet-gene-fruit.js'
import { petModelFixture } from './pet-model-fixture.js'
import { petEvolutionRule } from '../src/pet-evolution.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'

test('imported zero rank partner can evolve once at the table level without a login rewrite', () => {
    const f = petModelFixture('wire-rank-evolution')
    try {
        const rule = petEvolutionRule(500258)
        let id
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 70
            const [pet] = createCustomizedPets(f.tables, state, 5002581, 1)
            id = pet.guid
            Object.assign(pet, {
                rank: 0,
                lv: rule.levelNeed - 1,
                soul_link_level: '4294967297',
                is_initial_partner: true,
            })
        })
        const session = {}
        const call = (name, data) => f.call(name, data, session)
        const login = () => call('EnterGame', { open_id: f.name })
        const current = () => f.state().pets.find((p) => p.guid === id)
        const evolve = () => call('RankUpPet', { u64: id })
        login()
        assert.equal(current().rank, 0)
        assert.equal(f.state().petEvolutionHistory?.[id], undefined)
        assert.throws(evolve, { code: ErrorCode.PetRankUpFail })
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === id).lv = rule.levelNeed
        })
        const before = structuredClone(current())
        const packets = evolve()
        assert.equal(current().rank, 2)
        assert.equal(current().config_id, rule.nextPetId)
        assert.equal(current().feature, before.feature)
        assert.deepEqual(current().gene_infos, before.gene_infos)
        const update = packets.find((p) => p.id === 6517)
        assert(packets.indexOf(update) >= 0 && packets.indexOf(update) < packets.findIndex((p) => p.id === 6510))
        const wire = f.protocol
            .decode(f.protocol.byId.get(6517).rsp, update.payload)
            .pet_infos.pets.find((p) => p.guid === id)
        assert.equal(wire.config_id, rule.nextPetId)
        assert.equal(wire.soul_link_level, before.soul_link_level)
        assert(wire.is_initial_partner)
        assert.throws(evolve, { code: ErrorCode.PetRankUpFail })
        f.store.flushPending()
        assert.equal(committedPlayer(f.store, f.session.id).persisted.petEvolutionHistory[id].length, 1)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(current().config_id, rule.nextPetId)
        assert.equal(f.state().petEvolutionHistory[id].length, 1)
    } finally {
        f.store.close()
    }
})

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
    assert.equal(profile.rank, 0)
    assert.equal(profile.soul_link_level, '4294967297')
    assert.equal(pet.rank, 1)
    assert.equal(pet.type, 1)
    assert.equal(profile.mutation_times, 18)
    assert.deepEqual(
        profile.gene_infos,
        before.gene_infos.toSorted((a, b) => a.pos - b.pos),
    )
    assert.deepEqual(pet.gene_infos, imported.gene_infos)
    const roundTrip = structuredClone(profile)
    restoreWirePet(tables, roundTrip)
    assert.deepEqual(roundTrip.gene_infos, pet.gene_infos)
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
