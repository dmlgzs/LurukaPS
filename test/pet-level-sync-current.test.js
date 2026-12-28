import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPets } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'
import { combatState } from '../src/combat-state.js'
import { petModules, heroBattleLimits } from '../src/battle.js'
import { rebaseFriendlyPetMax } from '../src/friendly-pet-state.js'
import { ErrorCode } from '../src/error-codes.js'

test('6509 publishes one settled upgrade before the handbook and does not rebuild the roster for EXP only', () => {
    const f = petModelFixture('level-single-pet')
    const { tables, game, protocol } = f
    const packet = game.packet
    try {
        const guid = f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 40
            syncLinkPower(tables, s)
            const [p] = createPets(tables, s, 500399, 1, 1001, () => 0)
            p.lv = 24
            p.exp = 135
            createPets(tables, s, 500072, 2, 1001, () => 0)
            grantRewards(tables, s, [
                { itemtype: 3, itemid: 402000, itemnum: 2 },
                { itemtype: 3, itemid: 402001, itemnum: 1 },
                { itemtype: 3, itemid: 1700001, itemnum: 1 },
                { itemtype: 3, itemid: 1750038, itemnum: 1 },
            ])
            return p.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.store.transact(f.session.id, 0, (s) => {
            const combat = combatState(s, game.clock())
            const pet = s.pets.find((p) => p.guid === guid)
            const max_hp = heroBattleLimits(petModules(tables, s, pet, [])).hp
            combat.friendlyPets = {
                [guid]: {
                    uuid: guid,
                    version: 1,
                    hp: Math.floor(max_hp / 2),
                    max_hp,
                    alive_state: 0,
                    duration: 20,
                    remaining: 0,
                },
            }
            combat.petSp = { [guid]: 17 }
        })
        // onBtnTrain sends these as independent requests. An intervening
        // combat transition must prevent each operation from spending.
        const enemy = ((3n << 56n) | 12346n).toString()
        f.call('ObjHatredIncSync', {
            inc: true,
            info: { id: enemy, target_obj_ids: [], player_obj_ids: [f.session.id] },
        })
        const inBattle = structuredClone(f.state())
        const experience = { pet_id: guid, items: [{ item_id: 402001, item_num: 1 }] }
        const potential = { pet_id: guid, items: [{ item_id: 1700001, item_num: 1 }] }
        const gene = { pet_id: guid, item_id: 1750038, slot_pos: 0 }
        for (const [name, request] of [
            ['LvUpPet', experience],
            ['LvUpComprehension', potential],
            ['UseGeneFruitReq', gene],
        ]) {
            assert.throws(() => f.call(name, request), { code: ErrorCode.PlayerInFight })
        }
        assert.deepEqual(f.state(), inBattle)
        f.call('HatredResetToHomeSync', { obj_id: enemy })
        const built = []
        game.packet = function (name, data, ...args) {
            if (name === 'CSProtoHeroAttrInfoSync') built.push(['attributes', data.heros.map((h) => h.hero_guid)])
            if (name === 'CSProtoPetInfoSync') built.push(['profile', data.pet_infos.pets.map((p) => p.guid)])
            return packet.call(this, name, data, ...args)
        }
        const feed = (item_id) => f.call('LvUpPet', { pet_id: guid, items: [{ item_id, item_num: 1 }] })
        const prior = f.state().combat.friendlyPets[guid]
        const first = feed(402001)
        const upgraded = f.state().combat.friendlyPets[guid]
        assert(upgraded.max_hp > prior.max_hp)
        assert.equal(upgraded.hp, Math.round((prior.hp * upgraded.max_hp) / prior.max_hp))
        assert.deepEqual(built, [
            ['profile', [guid]],
            ['attributes', [guid]],
        ])
        const order = first.map((p) => p.id).filter((id) => [10006, 10009, 11020, 6517, 5008, 6509].includes(id))
        assert.deepEqual(order, [10006, 10009, 11020, 6517, 5008, 6509])
        const vitals = protocol.decode('SCObjBattleInfoSync', first.find((p) => p.id === 10009).payload).infos
        assert.deepEqual(
            vitals.map((x) => [x.uuid, x.hp, x.sp, x.reason]),
            [[guid, f.state().combat.friendlyPets[guid].hp, 17, 0]],
        )
        const info = protocol
            .decode('SCPetHandbookInfoSync', first.find((p) => p.id === 11020).payload)
            .infos.find((p) => p.pet_id === 500399)
        assert.equal(info.tasks.find((t) => t.task_id === 2490).count, 25)
        built.length = 0
        const second = feed(402000)
        assert.deepEqual(f.state().combat.friendlyPets[guid], upgraded)
        assert.deepEqual(built, [['profile', [guid]]])
        assert.equal(f.state().pets.find((p) => p.guid === guid).exp, 265)
        assert.deepEqual(
            second.map((p) => p.id).filter((id) => [10006, 11020, 6517, 5008, 6509].includes(id)),
            [6517, 5008, 6509],
        )
        const checkFruit = (name, request, ack) => {
            built.length = 0
            const ids = f.call(name, request).map((p) => p.id)
            assert.deepEqual(built, [
                ['profile', [guid]],
                ['attributes', [guid]],
            ])
            assert(
                ids.indexOf(6517) >= 0 &&
                    ids.indexOf(6517) < ids.indexOf(10006) &&
                    ids.indexOf(10006) < ids.indexOf(ack),
            )
        }
        checkFruit('LvUpComprehension', potential, 6533)
        checkFruit('UseGeneFruitReq', gene, 6523)
    } finally {
        game.packet = packet
        f.store.close()
    }
})

test('material HP scaling preserves recovery, leaves other updates absolute and never creates life', () => {
    const row = { version: 1, uuid: '17', hp: 1, max_hp: 2, alive_state: 0, duration: 20, remaining: 0 }
    const s = { world: { map_id: 100 }, combat: { map_id: 100, friendlyPets: { 17: row } } }
    const resize = (max, material = true) => {
        rebaseFriendlyPetMax(s, '17', max, material)
        return s.combat.friendlyPets[17]
    }
    assert.equal(resize(5).hp, 3)
    assert.equal(resize(10, false).hp, 3)
    assert.equal(resize(1).hp, 1)
    const clock = { at: 1800000000, session: 'a'.repeat(64), ready: true, running: false }
    s.combat.friendlyPets[17] = { ...row, hp: 0, alive_state: 1, remaining: 15, clock }
    assert.deepEqual(resize(400), { ...row, alive_state: 1, hp: 100, max_hp: 400, remaining: 15, clock })
    rebaseFriendlyPetMax(s, '18', 500, true)
    assert.equal(s.combat.friendlyPets[18], undefined)
})
