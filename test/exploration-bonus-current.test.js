import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { wildBirthBatch } from '../src/wild-births.js'
import { explorationBonus } from '../src/exploration-bonus.js'
import { calculatePetCatchRate, currentPetCatchInputs } from '../src/pet-catch-rate.js'
import policy from '../configs/pet-catch-policy.json' with { type: 'json' }

const tables = new Tables(configuration().tables),
    listed = tables.get('explore_map_reward').some((row) => row.parameter)

function withBonus(value, run) {
    const before = policy.explorationBonus
    policy.explorationBonus = value
    try {
        return run()
    } finally {
        policy.explorationBonus = before
    }
}
const at = (lv, map = 100) => ({
    world: { map_id: map },
    exploration: { map_info: [{ map_id: map, lv }], mission_info: [] },
})
// The size of the first draw is the total weight of the species' appearances.
function birthTotal(state, rebirth = false) {
    const totals = [],
        row = tables.find('worldmap_100', 6101566),
        c = {
            tables,
            state,
            now: 1800000000,
            randomInt: (n) => {
                if (n > 1000) totals.push(n)
                return 0
            },
        }
    const birth = wildBirthBatch(c)
    birth(row)
    if (rebirth) birth(row, {}, true)
    return totals
}

test('exploration levels add nothing while the rule is closed or the table lists no amounts', () => {
    for (const rule of listed ? ['closed'] : ['closed', 'table-parameter'])
        withBonus(rule, () => {
            assert.equal(explorationBonus(tables, at(10)), undefined)
            assert.deepEqual(birthTotal(at(10), true), [1000000, 1000000])
        })
})

test('each level raises only the appearances its species has, on its own map', { skip: !listed }, () => {
    const row = tables.find('worldmap_100', 6101566),
        pack = Number(String(tables.find('world_enemy_group', row.expandId).enemyList).split('|')[0]),
        pet = tables.find('pet', tables.find('enemy', tables.find('enemy_pack', pack).enemyId).petId),
        owned = new Map(pet.petDailyRefreshProb.split('|').map((pair) => pair.split('#').map(Number))),
        listedOdds = (level) =>
            tables
                .get('explore_map_reward')
                .filter((entry) => entry.mapId === 100 && entry.exploreLevel <= level)
                .filter((entry) => [1, 5].includes(entry.systemUnlock))
                .flatMap((entry) => entry.parameter.split('|').map((pair) => pair.split('#').map(Number)))
                .reduce((sum, [id, amount]) => sum + (owned.get(id) > 0 ? amount : 0), 0)
    assert(listedOdds(10) > listedOdds(4) && listedOdds(4) > 0 && listedOdds(3) === 0)
    withBonus('table-parameter', () => {
        for (const level of [0, 3, 4, 5, 6, 10]) {
            const total = 1000000 + listedOdds(level)
            assert.deepEqual(birthTotal(at(level), true), [total, total], `level ${level}`)
        }
        assert.equal(explorationBonus(tables, { ...at(10, 101), world: { map_id: 100 } }), undefined)
    })
})

test('the star-link amount joins the other card bonuses', { skip: !listed }, () => {
    const f = petModelFixture('exploration-catch')
    try {
        const reward = tables.get('explore_map_reward').find((row) => row.mapId === 100 && row.systemUnlock === 7),
            card = f.tables.get('pet_catchitem').find((row) => !row.isFixed),
            petId = 500023,
            enemy = f.tables.get('enemy').find((row) => row.petId === petId),
            inputs = (lv) => {
                const state = structuredClone(f.state())
                Object.assign(state.world, { map_id: 100, pos: { x: 0, y: -99999999, z: 0 } })
                state.exploration = at(lv).exploration
                return currentPetCatchInputs(
                    { tables: f.tables, state, now: 1800000000, rebornDoors: f.game.rebornDoors },
                    { id: '1', petId, enemy: { level: 20, max_hp: 100, config_id: enemy.id } },
                    card,
                    0,
                )
            }
        withBonus('table-parameter', () => {
            const before = inputs(reward.exploreLevel - 1),
                after = inputs(reward.exploreLevel)
            assert.equal(after.worldBonus - before.worldBonus, Number(reward.parameter))
            assert(calculatePetCatchRate(tables, card, after) >= calculatePetCatchRate(tables, card, before))
        })
        withBonus('closed', () => assert.equal(inputs(reward.exploreLevel).worldBonus, inputs(1).worldBonus))
    } finally {
        f.store.close()
    }
})
