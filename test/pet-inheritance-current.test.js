import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { battleAttributeTotals, petModules } from '../src/battle.js'

test('equipping ornaments publishes split base and bonus inheritance to the carried pet once', () => {
    const f = ornamentFixture('pet-inherit-current', { layoutVersion: 5 })
    const { tables, protocol, store, session } = f
    try {
        store.transact(session.id, 0, (s) => {
            grantRewards(tables, s, [{ itemtype: 5, itemid: 500093, itemnum: 1 }])
            s.pets[0].favor_lv = 2
            s.player.heros_info.heros[0].hero_lv = 20
        })
        const state = f.state()
        const hero = state.player.heros_info.heros[0],
            pet = state.pets[0]
        f.call('WearPet', { hero_guid: hero.guid, pet_guid: pet.guid })
        const frames = f.call('QuickWear', {
            hero_guid: hero.guid,
            ornament_guids: state.ornaments.slice(0, -1).map((item) => item.guid),
        })
        const sync = protocol.byName.get('CSProtoHeroAttrInfoSync')
        const actors = frames.filter((p) => p.id === sync.id).flatMap((p) => protocol.decode(sync.rsp, p.payload).heros)
        const owner = battleAttributeTotals(actors.find((x) => x.hero_guid === hero.guid))
        // The first roster sync also unlocks handbook stats. Compare the same
        // acquired pet and handbook with and without its owner's contribution.
        const current = f.state()
        const own = battleAttributeTotals(
            petModules(
                tables,
                current,
                current.pets.find((x) => x.guid === pet.guid),
                [],
            ),
        )
        const equipped = actors.find((x) => x.hero_guid === pet.guid)
        const combined = battleAttributeTotals(equipped)
        const innate = battleAttributeTotals({ modules: equipped.modules.filter((m) => m.module_type === 4) })
        assert.equal(innate.get(2001), 23)
        assert.deepEqual(
            [1, 1001, 2001].map((id) => owner.get(id)),
            [1121652, 1450, 104],
        )
        // 112.1652 ATK grants 11. The 14.5% and +104 bonuses give
        // floor(16.26 + 104) = 120, hence 12 more at favor level 2.
        assert.deepEqual(
            [2001, 2003, 2005].map((id) => (combined.get(id) ?? 0) - (own.get(id) ?? 0)),
            [23, 3, 102],
        )
        const detached = f.call('WearPet', { hero_guid: hero.guid, pet_guid: '0' })
        const cleared = detached
            .filter((p) => p.id === sync.id)
            .flatMap((p) => protocol.decode(sync.rsp, p.payload).heros)
            .find((x) => x.hero_guid === pet.guid)
        assert.deepEqual(battleAttributeTotals(cleared), own)
    } finally {
        store.close()
    }
})
