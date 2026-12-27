import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { petData } from '../src/pets.js'
import { petModules, petSkillSlotBindings } from '../src/battle.js'
import { playerDataWire } from '../src/player-data-wire.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { hydrateTrialPet } from '../src/trial-pet-hydration.js'
import { geneStartupSkills } from '../src/pet-dna-skills.js'
import { Protocol } from '../src/protocol.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const trial = (id) => hydrateTrialPet(tables, id, ((9n << 56n) | (BigInt(id) << 32n) | 1n).toString())
function wire(id, value) {
    const schema = protocol.byId.get(id).rsp
    return protocol.decode(schema, protocol.encode(schema, playerDataWire(schema, value, { tables, protocol })))
}
function modules(state, pet) {
    return new Map(
        wire(10006, { heros: [petModules(tables, state, pet, [])] }).heros[0].modules.map((m) => [
            m.module_type,
            m.sub_modules[0],
        ]),
    )
}
function slots(skills) {
    const map = new Map(skills.map((s) => [s.skill_slot, s.skill_id]))
    assert.equal(map.size, skills.length)
    return map
}
test('trial skill validation and gene startup share a single scan of skill_level', () => {
    let reads = 0
    const source = Object.create(tables)
    const rows = new Proxy(tables.get('skill_level'), {
        get(target, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads++
            return target[key]
        },
    })
    source.get = (name) => (name === 'skill_level' ? rows : tables.get(name))
    const pet = hydrateTrialPet(source, 310, ((9n << 56n) | (310n << 32n) | 1n).toString())
    assert.equal(geneStartupSkills(source, pet, { includeNumeric: true }).length, 5)
    assert.equal(reads, rows.length)
})
test('6517 and 10006 separate owned profile, blink, mount and duel skills', () => {
    const state = seedPlayer(tables, 1, 'owned-skill-view')
    const pet = petData(tables, 500072, '144115188075855873', 0, 1001, () => 0)
    state.pets = [pet]
    const saved = structuredClone(pet)
    const profile = wire(6517, petSyncPresentation(tables, state, { pet_infos: { pets: [pet] } })).pet_infos.pets[0]
    const ui = slots(profile.inherent_skills)
    assert.equal(ui.get(206), 50007201)
    assert(!ui.has(351) && !ui.has(205) && !ui.has(751))
    const all = slots(modules(state, pet).get(4).skills.skills)
    assert.deepEqual(all, new Map([...ui, [205, 50007203], [751, 50007205]]))
    assert(!petSkillSlotBindings(tables, state, pet).has(50007205))
    assert(!petSkillSlotBindings(tables, state, pet).has(51020022))
    assert.deepEqual(pet, saved)
})
test('5988 publishes trial level, card, aptitude, open gene slots and initial satiety without touching the save', () => {
    const pet = trial(310),
        saved = structuredClone(pet)
    const row = wire(5988, { trial_pets: [pet] }).trial_pets[0]
    assert.equal(row.type, 0)
    assert.equal(row.rank, 0)
    assert.equal(row.base_lv, 80)
    assert.equal(row.catch_item, 1000009)
    assert.equal(row.satiety_val, 60)
    assert.equal(row.soul_link_level, '4294967297')
    assert.equal(row.talent_grade, 2)
    assert.equal(row.gene_state, 8)
    assert.equal(row.gene_infos.length, 5)
    assert.deepEqual(Object.fromEntries(row.kibo_comprehension.map((c) => [c.attr_id, c.value])), {
        1: 102,
        3: 110,
        5: 102,
        7: 375,
        229: 102,
        230: 102,
    })
    assert.equal(row.labor_infos[0].upper_labor_grade, 0)
    assert.deepEqual(pet, saved)
    const partial = wire(5988, { trial_pets: [{ guid: pet.guid }] }).trial_pets[0]
    assert(!Object.hasOwn(partial, 'base_lv') && !Object.hasOwn(partial, 'talent_grade'))
})
test('10006 customized trial movement uses module 6 for both rideable and walking-only pets', () => {
    const state = seedPlayer(tables, 1, 'trial-movement')
    const speeds = (pet) => {
        const battle = modules(state, pet)
        assert(!battle.get(4).attrs.attrs.some((a) => a.attr_id === 35 || a.attr_id === 36))
        return Object.fromEntries(battle.get(6).attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]))
    }
    const mount = { ...trial(310), speed: 9643 }
    assert.deepEqual(speeds(mount), { 35: 67500, 36: 81001 })
    assert.equal(mount.speed, 9643)
    assert.deepEqual(speeds(trial(330)), { 35: 85000, 36: 85000 })
})

test('5988 pet-only update and 10006 trial 310 include exact movement and gene skill lists', () => {
    const state = seedPlayer(tables, 1, 'trial-skill-view')
    const pet = trial(310),
        saved = structuredClone(pet)
    const profile = wire(5988, { trial_pets: [pet] }).trial_pets[0]
    const ui = slots(profile.inherent_skills)
    assert.equal(ui.get(206), 50030601)
    assert(!ui.has(205) && !ui.has(751))
    const battle = modules(state, pet)
    assert.deepEqual(slots(battle.get(4).skills.skills), new Map([...ui, [751, 50030607], [205, 50030603]]))
    assert.deepEqual(
        battle
            .get(5)
            .skills.skills.map((s) => s.skill_id)
            .sort(),
        [532040, 532043, 532049, 532052, 536029],
    )
    assert.equal(battle.get(5).attrs.attrs.find((a) => a.attr_id === 21).attr_val, '1200')
    assert.deepEqual(pet, saved)
})
