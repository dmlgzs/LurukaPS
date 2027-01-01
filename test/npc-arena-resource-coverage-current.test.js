import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { arenaDamageElement } from '../src/npc-kibo-damage-inputs.js'
import { evaluateArenaFormula } from '../src/npc-kibo-formulas.js'
import { arenaElementMetadata } from '../src/npc-kibo-elements.js'

const read = (name) => JSON.parse(fs.readFileSync(new URL(`../configs/${name}.json`, import.meta.url)))

test('every kibo ultimate of the loaded tables has a cast duration', () => {
    const casts = new Set(Object.keys(read('npc-arena-cast-durations').tracks).map((key) => +key.split(':')[0])),
        missing = new Set()
    for (const pet of new Tables(configuration().tables).get('pet'))
        for (const entry of String(pet.kiboSkillList ?? '').split('|')) {
            const [slot, skill] = entry.split('#').map(Number)
            if (slot === 206 && !casts.has(skill)) missing.add(`${pet.id}:${skill}`)
        }
    assert.deepEqual([...missing], [])
})

test('added resources are usable and the break and duel catalogues agree on them', () => {
    const damage = read('npc-arena-damage').elements,
        breaks = read('current-break-catalog').elements
    // Kibo that first appear in the 1.1 tables.
    for (const pet of [500237, 500443, 500717, 500757, 500893, 501000]) {
        const own = Object.keys(damage).filter((id) => id.startsWith(String(pet)))
        assert(own.length, `Kibo ${pet} has no damage element`)
        for (const id of own) {
            assert(arenaDamageElement(+id))
            assert(arenaElementMetadata(+id))
            assert(breaks[id], `Element ${id} is missing from the break catalogue`)
        }
    }
})

test('every kibo damage element has an executable formula', () => {
    const { formulas } = read('npc-arena-formulas')
    for (const [id, { config }] of Object.entries(read('npc-arena-damage').elements))
        if (id.startsWith('500') && config.formula_id)
            assert(formulas[config.formula_id], `Element ${id} uses unknown formula ${config.formula_id}`)
    // target.ELEMENT_LAYERS[H]*self.ATK[0]*I/10000
    const asked = [],
        parameters = [1500, 0, 0, 0, 0, 10000, 10000, 500757029, 6700],
        value = evaluateArenaFormula(124, {
            parameter: (index) => parameters[index],
            entity: (entry) => {
                asked.push([entry.target, entry.operation, entry.custom_int])
                return entry.operation === -1 ? 3 : 2000
            },
        })
    assert.equal(value, 4020)
    assert.deepEqual(asked, [
        [2, -1, -7],
        [1, 1, 0],
    ])
})
