import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('captured field chest and playable score claim use source120 without changing once-only delivery', () => {
    const f = petModelFixture('world-reward-presentation-current'),
        source = new WorldObjectCatalog(f.tables).object(100, 401151),
        decode = (frames, id) =>
            f.protocol.decode(f.protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload),
        assertOwned = (rewards, before) => {
            for (const item of rewards) {
                const { itemtype, itemid, itemnum, sort_arg1, sort_arg2 } = item
                const row = f.tables.find({ 3: 'common_item', 10: 'currency', 15: 'accessory' }[itemtype], itemid)
                assert.equal(sort_arg1, itemtype === 10 ? row.quality : row.rarity)
                assert.equal(sort_arg2, itemtype === 10 ? 0 : row.type)
                assert.equal(item.display_items.length, 1)
                const [card] = item.display_items
                assert.deepEqual(
                    [card.itemtype, card.itemid, card.itemnum, card.sort_arg1, card.sort_arg2],
                    [itemtype, itemid, itemnum, sort_arg1, sort_arg2],
                )
                assert.equal(card.guid ?? '0', '0')
                assert.deepEqual(card.display_items, [])
            }
            const equipment = rewards.filter((item) => item.itemtype === 15)
            assert(equipment.length > 0)
            const ownedItems = f.state().ornaments ?? []
            assert.equal(ownedItems.length, before + equipment.length)
            for (const item of equipment) {
                assert.equal(item.itemnum, 1)
                const owned = ownedItems.find((owned) => String(owned.guid) === String(item.guid))
                assert.equal(owned?.id, item.itemid)
            }
        }
    try {
        // Captures20261206054832/20261206055933 use these current sources.
        // Scene position and the finished playable are trusted checkpoints;
        // this test does not replay a complete puzzle or story prerequisite.
        assert.equal(source.spawner.objectType, 35)
        assert.equal(source.row.statusReward, '6001101')
        assert.equal(f.tables.find('playable', 10108).statusReward, '6001501')
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            state.world.map_id = 100
            state.world.pos = source.pos
        })
        const chestRequest = {
                objs: [
                    {
                        obj: { obj_id: source.row.id, complete: true, state_data: {}, pos: source.pos },
                        pos: source.pos,
                    },
                ],
            },
            beforeChest = f.state().ornaments?.length ?? 0,
            chestFrames = f.call('WorldObjInteract', chestRequest),
            chest = decode(chestFrames, 9133).objs[0],
            scene = decode(chestFrames, 9103)
        assert.equal(chest.rewards.src, 120)
        assert.deepEqual(chest.drop_ids, [6001101])
        assert(chestFrames.findIndex((p) => p.id === 9133) < chestFrames.findIndex((p) => p.id === 9103))
        assert.equal(scene.map_info.objs[0].obj_id, source.row.id)
        assert.equal(scene.map_info.objs[0].complete, true)
        assert.equal(scene.map_info.objs[0].active, false)
        assertOwned(chest.rewards.rewards, beforeChest)
        const equipment = decode(chestFrames, 6029).ornaments
        assert.equal(equipment.length, chest.rewards.rewards.filter((item) => item.itemtype === 15).length)
        for (const item of equipment) {
            const cfg = f.tables.find('accessory', item.id)
            const source = f.tables.get('smelt_return').find((row) => row.type === 15 && row.itemId === item.id)
            assert.equal(item.group, cfg.mainAttr)
            assert.deepEqual(item.affixes, [{ type: 1, id: 0, val: 0 }])
            assert.deepEqual(
                item.decomposes.map((r) => [r.item_type, r.item_id, r.item_num].join('#')),
                [source.smeltCoinNumber],
            )
        }
        const claimedChest = structuredClone(f.state().player),
            chestEquipment = structuredClone(f.state().ornaments)
        assert.deepEqual(decode(f.call('WorldObjInteract', chestRequest), 9133).objs[0].rewards.rewards, [])
        assert.deepEqual(f.state().player, claimedChest)
        assert.deepEqual(f.state().ornaments, chestEquipment)

        f.store.transact(f.session.id, 0, (state) => {
            state.playableFinishes ??= {}
            state.playableFinishes[10108] = { play_id: 10108, map_id: 100, score: 0, reward_info: 0 }
        })
        const request = { play_id: 10108, reward_info: '2' },
            beforeClaim = structuredClone(f.state()),
            packet = f.game.packet
        f.game.packet = function (name, ...args) {
            if (name === 9409) throw Error('score reward presentation codec failure')
            return packet.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('PlayableScoreReward', request), /score reward presentation codec failure/)
        } finally {
            f.game.packet = packet
        }
        assert.deepEqual(f.state(), beforeClaim)
        const beforeScore = f.state().ornaments.length,
            score = decode(f.call('PlayableScoreReward', request), 9409)
        assert.equal(score.rewards.src, 120)
        assert.deepEqual(score.drop_id, [6001501])
        assertOwned(score.rewards.rewards, beforeScore)
        assert.equal(f.state().playableFinishes[10108].reward_info, 2)
        const claimedScore = structuredClone(f.state().player),
            scoreEquipment = structuredClone(f.state().ornaments)
        assert.deepEqual(decode(f.call('PlayableScoreReward', request), 9409).rewards.rewards, [])
        assert.deepEqual(f.state().player, claimedScore)
        assert.deepEqual(f.state().ornaments, scoreEquipment)
        const login = f.call('EnterGame', { open_id: f.name, reconnect: true }, {})
        const bag = decode(login, 6031).ornaments
        for (const item of equipment)
            assert.deepEqual(
                bag.find((r) => r.guid === item.guid),
                item,
            )
        assert.deepEqual(f.state().ornaments, scoreEquipment, 'wire metadata never becomes saved loot')
    } finally {
        f.store.close()
    }
})
