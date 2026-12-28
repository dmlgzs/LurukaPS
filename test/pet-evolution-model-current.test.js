import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { createPets } from '../src/pets.js'
import { ErrorCode } from '../src/error-codes.js'
import { planPetEvolution } from '../src/pet-evolution.js'

test('current6510 rejects a successor with a missing unit before changing the owned pet, histories or target progress', () => {
    const f = achievementFixture('evolution-target-model-current', ':memory:', {
        prepareTables(tables) {
            // Only this private Tables instance has a broken foreign key.
            // Configure before Game/model-catalog initialization.
            const missing = Math.max(...tables.get('unit').map((r) => r.id)) + 1,
                route = tables.get('pet_rank').find((r) => r.petId === 500002)
            assert(!tables.find('unit', missing))
            tables.find('pet', route.nextPetId).unitId = missing
        },
    })
    let guid
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const pet = createPets(f.tables, s, 500002, 1)[0]
            pet.lv = f.tables.get('pet_rank').find((r) => r.petId === 500002).levelNeed
            guid = pet.guid
        })
        const before = structuredClone(f.state())
        assert.throws(
            () =>
                planPetEvolution(
                    f.tables,
                    before,
                    before.pets.find((r) => r.guid === guid),
                    () => 0,
                ),
            (error) =>
                error.code === ErrorCode.GameConfig && /Pet model configuration is unavailable/.test(error.message),
        )
        assert.throws(
            () => f.call('RankUpPet', { u64: guid }),
            (error) => {
                assert.equal(error.code, ErrorCode.GameConfig)
                assert.match(error.message, /Pet model configuration is unavailable/)
                return true
            },
        )
        assert.deepEqual(f.state(), before)
        assert.equal(f.state().pets.find((r) => r.guid === guid).config_id, 500002)
        assert.equal(f.state().petEvolutionHistory?.[guid], undefined)
    } finally {
        f.store.close()
    }
})
