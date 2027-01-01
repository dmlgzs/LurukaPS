import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { currentPetCatchInputs } from '../src/pet-catch-rate.js'
import { ErrorCode } from '../src/error-codes.js'

const inputs = (f) => {
    const enemy = { ...f.tables.get('enemy').find((row) => row.petId === 500023), config_id: 0, level: 5, max_hp: 100 }
    return currentPetCatchInputs(
        { tables: f.tables, state: f.state(), now: 1800000000, rebornDoors: f.game.rebornDoors },
        { petId: 500023, id: '1', enemy },
        { type: 1 },
        0,
    )
}
const addBonus = (f, text) =>
    f.tables.cache.set(
        'pet_catchitem_world',
        f.tables.get('pet_catchitem_world').map((row) => ({ ...row, areaPlus: row.areaPlus + text })),
    )

test('a bonus area without a world_area row does not block capture', (t) => {
    const f = petModelFixture('catch-area')
    t.after(() => f.store.close())
    const warn = t.mock.method(console, 'warn', () => {})
    addBonus(f, '|99999999#15')
    assert.equal(inputs(f).worldBonus, 0)
    inputs(f)
    const logged = warn.mock.calls.filter((call) => String(call.arguments[0]).includes('bonus-area-missing'))
    assert.equal(logged.length, 1)
    assert(logged[0].arguments[0].includes('99999999'))
})

test('a malformed bonus entry is still rejected', (t) => {
    const f = petModelFixture('catch-area-bad')
    t.after(() => f.store.close())
    addBonus(f, '|99999999#x')
    assert.throws(() => inputs(f), { code: ErrorCode.GameConfig })
})
