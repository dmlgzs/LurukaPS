import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { applyHatchEffects, hatchAppearanceProfile, validateHatchEffects } from '../src/hatch-effects.js'
import { wildEggCandidatePool } from '../src/wild-eggs.js'

const tables = new Tables(configuration().tables)

test('every wild egg placed in the two open regions can be picked up', () => {
    let sources = 0
    for (const map of [100, 101])
        for (const row of tables.get(`worldmap_${map}`)) {
            const spawner = tables.find('world_spawner', row.spawnerId)
            if (spawner?.objectType !== 31) continue
            assert(wildEggCandidatePool(tables, spawner).candidates.length > 0)
            sources++
        }
    assert(sources > 0)
})

test('a species with a variant model but no variant odds hatches as the normal look', () => {
    // 500747 owns one variant model in every supported table set and lists no odds for it.
    const pet = tables.find('pet', 500747)
    assert(tables.find('unit', pet.unitId).specialParm && !pet.petSpecial && !pet.petSpecialWeight)
    const profile = hatchAppearanceProfile(tables, 20004001, pet.id),
        variant = profile.original_weights.filter((row) => [1, 3].includes(row.type) && row.weight > 0)
    assert(variant.length > 0)
    for (const row of variant) assert.equal(profile.effective_weights[row.type].weight, 0)
    assert.equal(
        profile.effective_weights.reduce((sum, row) => sum + row.weight, 0),
        10000,
    )
    const plan = validateHatchEffects(tables, { configid: 20004001, egg_affix: [] })
    const hatched = { config_id: pet.id },
        before = profile.original_weights.slice(0, variant[0].type).reduce((sum, row) => sum + row.weight, 0)
    applyHatchEffects(tables, hatched, plan, () => before)
    assert.equal(hatched.color, 0)
    assert.equal(hatched.special, 0)
    // An affix that promises a variant still needs a configured one.
    assert.throws(() => applyHatchEffects(tables, { config_id: pet.id }, { ...plan, variant: true }, () => 0))
})
