import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { heroModules, petModules } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('combat blocks paid hero and soul growth before mutation and permits the same level request after reset', () => {
    const f = petModelFixture('hero-growth-battle')
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.player.basic_info.lv = 40
            grantRewards(f.tables, state, [
                { itemtype: 1, itemid: 101010, itemnum: 1 },
                { itemtype: 10, itemid: 2, itemnum: 1000 },
                { itemtype: 3, itemid: 400000, itemnum: 1 },
                { itemtype: 9, itemid: 10196, itemnum: 2 },
            ])
        })
        const enemy = ((3n << 56n) | 12345n).toString()
        f.call('ObjHatredIncSync', {
            inc: true,
            info: { id: enemy, target_obj_ids: [], player_obj_ids: [f.session.id] },
        })
        const before = structuredClone(f.state())
        const hero_id = before.player.heros_info.heros.find((row) => row.conf_id === 101010).guid
        const [target, donor] = before.player.soulessence_infos.soulessences.slice(-2)
        const level = { hero_id, items: [{ item_id: 400000, item_num: 1 }] }
        const blocked = (name, data, rule) =>
            assert.throws(() => f.call(name, data), {
                code: ErrorCode.PlayerInFight,
                message: f.tables.find('fight_prohibit', rule).words,
            })
        blocked('LvUpHero', level, 1010)
        blocked('GradeUpHero', { u64: hero_id }, 1011)
        blocked('LvUpSkill', { hero_id, skill_id: 1 }, 1012)
        blocked('HeroRuneEquip', { hero_id, slot_ids: [0] }, 1019)
        blocked('HeroRuneLevelUp', { hero_id }, 1020)
        blocked('ComposeSoulEssence', { guid: target.guid, costs: [donor.guid] }, 1014)
        blocked('RisingStarSoulEssence', { guid: target.guid, guids: [donor.guid] }, 1014)
        assert.deepEqual(f.state(), before)
        f.call('HatredResetToHomeSync', { obj_id: enemy })
        f.call('LvUpHero', level)
        assert.equal(f.state().player.basic_info.gold, before.player.basic_info.gold - 20)
    } finally {
        f.store.close()
    }
})

test('6001 merges the paid upgrade into one 5008 and refreshes only the hero and its inheriting pet', () => {
    const f = petModelFixture('growth-single-hero')
    const { game, tables, protocol } = f
    const packet = game.packet
    try {
        const { owner, pet } = f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 40
            grantRewards(tables, s, [
                { itemtype: 10, itemid: 2, itemnum: 1000 },
                { itemtype: 3, itemid: 400000, itemnum: 2 },
                { itemtype: 1, itemid: 101010, itemnum: 1 },
            ])
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 101010)
            const [bound] = createPets(tables, s, 500399, 3, 1001, () => 0)
            Object.assign(hero, { pet_id: bound.guid, hero_lv: 24, hero_exp: 900 })
            bound.hero_id = hero.guid
            return { owner: hero.guid, pet: bound.guid }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const gold = f.state().player.basic_info.gold
        const built = []
        game.packet = function (name, value, ...rest) {
            if (name === 'CSProtoSyncPlayerData') built.push([5008, value.heros_info?.heros.map((h) => h.guid)])
            if (name === 'CSProtoHeroAttrInfoSync') built.push([10006, value.heros.map((h) => h.hero_guid)])
            if (name === 'CSProtoObjBattleInfoSync') built.push([10009, value.infos.map((h) => h.uuid)])
            return packet.call(this, name, value, ...rest)
        }
        const decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
        const feed = (lv, exp, count) => {
            built.length = 0
            const sent = f.call('LvUpHero', { hero_id: owner, items: [{ item_id: 400000, item_num: 1 }] })
            const ack = sent.findIndex((p) => p.id === 6001)
            assert(ack > 0)
            const updates = sent.slice(0, ack).filter((p) => p.id === 5008)
            assert.equal(updates.length, 1)
            const data = decode(updates[0])
            assert.deepEqual(
                data.heros_info.heros.map((h) => [h.guid, h.hero_lv, h.hero_exp]),
                [[owner, lv, exp]],
            )
            assert.equal(data.basic_info.gold, gold - 20 * (2 - count))
            assert.equal(data.sbag_infos.items[0].itemnum, count)
            return sent.slice(0, ack)
        }
        feed(24, 1000, 1)
        assert.deepEqual(built, [[5008, [owner]]])
        const frames = feed(25, 50, 0)
        assert.deepEqual(
            built.filter((r) => r[0] === 10006),
            [[10006, [owner, pet]]],
        )
        const attrs = frames.filter((p) => p.id === 10006).flatMap((p) => decode(p).heros)
        assert.deepEqual(
            attrs.map((r) => r.hero_guid),
            [owner, pet],
        )
        const s = f.state(),
            hero = s.player.heros_info.heros.find((h) => h.guid === owner)
        const expected = petModules(
            tables,
            s,
            s.pets.find((p) => p.guid === pet),
            [heroModules(tables, s, hero)],
        )
        const base = (actor) => actor.modules.find((m) => m.module_type === 4).sub_modules[0].attrs.attrs
        assert.deepEqual(base(attrs[1]), base(expected))
    } finally {
        game.packet = packet
        f.store.close()
    }
})
