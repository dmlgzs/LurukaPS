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
            s.pets[0].favor_val = 50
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
        const ownerInfo = actors.find((x) => x.hero_guid === hero.guid)
        const owner = battleAttributeTotals({ modules: ownerInfo.modules.filter((m) => m.module_type !== 11) })
        const favor = (actor) => battleAttributeTotals({ modules: actor.modules.filter((m) => m.module_type === 11) })
        assert.deepEqual(
            [...favor(ownerInfo)],
            [
                [2001, 20],
                [2003, 4],
                [2005, 80],
                [2229, 10],
            ],
        )
        assert.equal(battleAttributeTotals(ownerInfo).get(2001), 124)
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
        f.call('EnterHome', { creator_id: session.id })
        const raised = f
            .call('PetCaress', { u64: pet.guid })
            .filter((p) => p.id === sync.id)
            .flatMap((p) => protocol.decode(sync.rsp, p.payload).heros)
            .find((x) => x.hero_guid === hero.guid)
        assert.deepEqual(
            [...favor(raised)],
            [
                [2001, 30],
                [2003, 6],
                [2005, 120],
                [2229, 15],
            ],
        )
        const detached = f.call('WearPet', { hero_guid: hero.guid, pet_guid: '0' })
        const unbound = detached
            .filter((p) => p.id === sync.id)
            .flatMap((p) => protocol.decode(sync.rsp, p.payload).heros)
            .find((x) => x.hero_guid === hero.guid)
        assert(unbound.modules.some((m) => m.module_type === 11))
        assert.equal(favor(unbound).size, 0)
        const cleared = detached
            .filter((p) => p.id === sync.id)
            .flatMap((p) => protocol.decode(sync.rsp, p.payload).heros)
            .find((x) => x.hero_guid === pet.guid)
        assert.deepEqual(battleAttributeTotals(cleared), own)
    } finally {
        store.close()
    }
})
