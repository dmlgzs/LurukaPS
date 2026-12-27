import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { petSyncPresentation } from '../src/pet-model-presentation.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { hatchSeconds } from '../src/hatching-time.js'
import { ErrorCode } from '../src/error-codes.js'

test('6517 omits retired home talents without rewriting the stored worker or dropping current bonuses', () => {
    const f = petModelFixture('pet-retired-labor-talent')
    try {
        const pet = f.owned(500051)
        const saved = [20030110, 20020110]
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((p) => p.guid === pet.guid).talent_id = saved
        })
        const entry = f.protocol.byName.get('CSProtoPetInfoSync')
        const login = f.call('EnterGame', { open_id: f.name }, {})
        const profiles = f.protocol.decode(entry.rsp, login.find((p) => p.id === entry.id).payload).pet_infos.pets
        assert.deepEqual(profiles.find((p) => p.guid === pet.guid).talent_id, [20030110])
        assert.deepEqual(f.state().pets.find((p) => p.guid === pet.guid).talent_id, saved)

        // Synthetic helper isolates the same lookup in the incubation quote.
        const worker = { ...pet, work_build: 18, satiety_val: 100, labor_infos: [{ labor_id: 9, labor_grade: 1 }] }
        const quote = (talent_id) =>
            hatchSeconds(
                f.tables,
                { pets: [{ ...worker, talent_id }] },
                { guid: 18, build_id: 30231, station_pet_guid: worker.guid },
                f.tables.find('pet_egg', 50001001),
            )
        assert.equal(quote([20020110, 50010210]), quote([]) - 900)
        assert.throws(() => quote([99999999]), { code: ErrorCode.GameConfig })
    } finally {
        f.store.close()
    }
})

test('6517 sends PT_NORMAL on acquisition and login without changing stored ownership or trial types', () => {
    const f = petModelFixture('pet-type-current')
    try {
        const entry = f.protocol.byName.get('CSProtoPetInfoSync')
        const profiles = (packets) =>
            packets
                .filter((p) => p.id === entry.id)
                .flatMap((p) => f.protocol.decode(entry.rsp, p.payload).pet_infos.pets)
        const acquired = profiles(f.call('GMCommand', modelCommand('give', [5, 500024, 1])))
        const saved = f.state().pets.find((p) => p.config_id === 500024)
        assert.equal(saved.type, 1)
        assert.equal(BigInt(saved.guid) >> 56n, 2n)
        assert.equal(acquired.find((p) => p.guid === saved.guid).type, 0)
        const login = profiles(f.call('EnterGame', { open_id: f.name }, {}))
        assert.equal(login.find((p) => p.guid === saved.guid).type, 0)
        const partial = Object.freeze({ config_id: saved.config_id, guid: saved.guid, type: 1 })
        const trial = { config_id: saved.config_id, guid: ((9n << 56n) | 1n).toString(), type: 2 }
        const data = petSyncPresentation(f.tables, f.state(), { pet_infos: { pets: [partial, trial] } })
        const wire = f.protocol.decode(entry.rsp, f.protocol.encode(entry.rsp, data))
        assert.deepEqual(
            wire.pet_infos.pets.map((p) => p.type),
            [0, 2],
        )
        assert.equal(partial.type, 1)
        assert.equal(f.state().pets.find((p) => p.guid === saved.guid).type, 1)
    } finally {
        f.store.close()
    }
})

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
