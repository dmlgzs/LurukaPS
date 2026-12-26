import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { petData } from '../src/pets.js'
import { ErrorCode } from '../src/error-codes.js'

test('5981 validates every requested owned model before any batch swap and accepts both valid controls', () => {
    const f = achievementFixture('pet-model-quick', ':memory:', {
        prepareTables(tables) {
            // 500638 has a real unit in 1.0.0. Break only this test's foreign key.
            const config = tables.find('pet', 500638)
            assert(tables.find('unit', config.unitId))
            config.unitId = Math.max(...tables.get('unit').map((row) => row.id)) + 1
        },
    })
    try {
        f.store.transact(f.session.id, 0, (s) => {
            grantRewards(f.tables, s, [
                { itemtype: 1, itemid: 107002, itemnum: 1 },
                { itemtype: 5, itemid: 500072, itemnum: 1 },
                { itemtype: 5, itemid: 500261, itemnum: 1 },
            ])
            s.pets.push(petData(f.tables, 500638, '500638', 2999, undefined, () => 0))
        })
        const one = f.state().pets.find((p) => p.config_id === 500072),
            two = f.state().pets.find((p) => p.config_id === 500261),
            heroes = f.state().player.heros_info.heros.slice(0, 2),
            request = {
                type: 1,
                id: 1,
                infos: [
                    { hero_guid: heroes[0].guid, pet_guid: one.guid },
                    { hero_guid: heroes[1].guid, pet_guid: '500638' },
                ],
            },
            before = f.state()
        assert.throws(
            () => f.call('QuickChangeGroupInfo', request),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(f.state(), before)
        request.infos[1].pet_guid = two.guid
        f.call('QuickChangeGroupInfo', request)
        const group = f
            .state()
            .player.group_mgrs.find((row) => row.type === 1)
            .groups.find((row) => row.id === 1)
        assert.deepEqual(
            group.heros.map((slot) => slot.pet_id),
            [one.guid, two.guid],
        )
    } finally {
        f.store.close()
    }
})
