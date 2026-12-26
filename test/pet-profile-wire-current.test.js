import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'

test('6517 derives the current talent independently of row order and preserves trained labor on the wire', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base)
    const schema = protocol.byName.get('CSProtoPetInfoSync').rsp
    // Public gameplay fields only from the 500024 login sample. Do not use its inventory identity.
    const pet = {
        guid: '1',
        config_id: 500024,
        lv: 4,
        base_lv: 4,
        talent_grade: 6,
        comprehension: [
            [229, 4],
            [230, 2],
            [7, 4],
            [3, 6],
            [5, 4],
            [1, 6],
        ].map(([attr_id, level]) => ({ attr_id, level, init_level: level })),
        labor_infos: [
            { labor_id: 5, labor_grade: 20, upper_labor_grade: 20, labor_exp: 0 },
            { labor_id: 9, labor_grade: 19, upper_labor_grade: 19, labor_exp: 0 },
        ],
    }
    const state = { pets: [pet] }
    const snapshot = () => {
        const payload = petSyncPresentation(tables, state, { pet_infos: { pets: [pet] } })
        return protocol.decode(schema, protocol.encode(schema, payload)).pet_infos.pets[0]
    }
    const before = structuredClone(pet)
    const wire = snapshot()
    assert.equal(wire.talent_grade, 2)
    assert.deepEqual(
        wire.labor_infos.map((r) => [r.labor_id, r.labor_grade, r.upper_labor_grade, r.labor_exp]),
        [
            [5, 20, 0, 0],
            [9, 19, 0, 0],
        ],
    )
    assert.deepEqual(pet, before)
    pet.comprehension.find((r) => r.attr_id === 7).level = 9
    pet.labor_infos[0].upper_labor_grade = 44
    pet.labor_infos[1].labor_exp = 17
    const trained = snapshot()
    assert.equal(trained.talent_grade, 6)
    assert.deepEqual(trained.labor_infos, pet.labor_infos)
    assert.equal(pet.comprehension.find((r) => r.attr_id === 7).init_level, 4)
})
