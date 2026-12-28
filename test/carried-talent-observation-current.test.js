import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { petStateAchievementValue } from '../src/pet-state-achievements.js'
import { captureTalentSnapshot } from '../src/capture-talent-progress.js'

test('carried potential goals share one read-only calculation per observation while capture snapshots remain detached', () => {
    const tables = new Tables(configuration().tables),
        guid = permanentPetGuid(1, 1),
        heroId = ((1n << 56n) | 1n).toString(),
        rows = tables.get('pet_learningenum').map((row) => ({
            attr_id: row.attributeEnum,
            level: row.attributeEnum === 1 ? 8 : row.attributeEnum === 7 ? 7 : 5,
            init_level: 1,
        })),
        pet = { guid, config_id: 500297, type: 1, hero_id: heroId },
        hero = { guid: heroId, conf_id: 107003, type: 0, pet_id: guid },
        state = {
            world: { map_id: 100 },
            pets: [pet],
            player: {
                basic_info: { id: 1 },
                heros_info: { heros: [hero] },
                group_mgrs: [
                    {
                        type: 1,
                        cur_group: 1,
                        groups: [
                            {
                                id: 1,
                                heros: [
                                    { hero_id: heroId, pet_id: guid },
                                    { hero_id: heroId, pet_id: guid },
                                ],
                            },
                        ],
                    },
                ],
            },
        },
        clone = globalThis.structuredClone
    let reads = 0,
        copies = 0
    Object.defineProperty(pet, 'comprehension', {
        enumerable: true,
        get() {
            reads++
            return rows
        },
    })
    const facts = new Map()
    globalThis.structuredClone = function (value, ...args) {
        copies++
        return clone(value, ...args)
    }
    try {
        assert.equal(petStateAchievementValue(tables, state, [15041, 6, 1], facts), 1)
        const firstReads = reads
        assert(firstReads > 0)
        assert.equal(petStateAchievementValue(tables, state, [15041, 6, 2], facts), 1)
        assert.equal(petStateAchievementValue(tables, state, [15041, 6, 3], facts), 1)
        assert.equal(reads, firstReads, 'different display targets reuse the same fixed observation')
        assert.equal(copies, 0, 'a tier-only read must not construct captured history snapshots')
        const snapshot = captureTalentSnapshot(tables, pet)
        assert.equal(snapshot.total_iv, 18)
        assert.equal(snapshot.talent_id, 6)
        assert.deepEqual(snapshot.comprehension, rows)
        snapshot.comprehension[0].level = 0
        snapshot.formula.main[0][0] = -999
        snapshot.tier_range[0] = -999
        snapshot.attr_recommend[0] = -999
        assert.equal(captureTalentSnapshot(tables, pet).total_iv, 18)
        assert.notEqual(rows[0].level, 0)
        rows.find((row) => row.attr_id === 1).level = 5
        assert.equal(petStateAchievementValue(tables, state, [15041, 6, 1], new Map()), 0)
        assert(reads > firstReads, 'the next observation must recompute after training or roster changes')
        pet.hero_id = '0'
        assert.equal(petStateAchievementValue(tables, state, [15041, 6, 1], new Map()), 0)
        rows[0].level = 1.5
        assert.throws(() => captureTalentSnapshot(tables, pet), /potential levels are malformed/)
    } finally {
        globalThis.structuredClone = clone
    }
})
