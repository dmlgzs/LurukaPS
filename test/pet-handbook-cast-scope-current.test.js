import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { indexRoster } from '../src/roster-index.js'
import { preparePetHandbook, recordHandbookSkill, takePetHandbookSync } from '../src/pet-handbook.js'

test('13081 current casts avoid indexed roster scans and honor a changed roster revision', () => {
    const tables = new Tables(configuration().tables)
    const skills = [{ skill_slot: 206, skill_id: 50000102 }]
    const rows = Array.from({ length: 2000 }, (_, i) =>
        Object.freeze({
            guid: String(i + 1),
            config_id: i === 1999 ? 500001 : 500065,
            inherent_skills: skills,
            lv: 1,
            type: 1,
        }),
    )
    let reads = 0
    const pets = new Proxy(Object.freeze(rows), {
        get(o, k) {
            if (typeof k === 'string' && /^\d+$/.test(k)) reads++
            return o[k]
        },
    })
    indexRoster({ value: pets, rows: new Map(rows.map((value) => [value.guid, { value }])) })
    const state = {
        recordPets: [500001],
        pets,
        petRevision: 1,
        world: { map_id: 100 },
        petHandbookCasts: { 500001: 2 },
    }
    preparePetHandbook(tables, state, { force: true })
    takePetHandbookSync(state, tables)
    const cast = (n) =>
        recordHandbookSkill({ tables, state, id: 1 }, state.pets.at(-1), {
            skill: { skill_id: 50000102 },
            op_time: String(n),
        })
    reads = 0
    assert(cast(1))
    assert(!cast(1))
    assert.equal(reads, 2, 'only the two explicit caller reads')
    const reference = { ...state, pets: rows, petHandbook: {}, petHandbookDirtyIds: [] }
    preparePetHandbook(tables, reference, { force: true })
    assert.deepEqual(state.petHandbook, reference.petHandbook)
    assert.deepEqual(state.petHandbookBonuses, reference.petHandbookBonuses)
    assert.deepEqual(takePetHandbookSync(state, tables), takePetHandbookSync(reference, tables))
    state.pets = [{ ...rows.at(-1), lv: 30 }]
    state.petRevision++
    assert(cast(2))
    assert.equal(state.petHandbook[500001].max_level, 30)
    assert.equal(state.petHandbookCasts[500001], 4)
})
