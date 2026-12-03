import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { grantRewards, parseRewards } from '../src/rewards.js'
import { GachaCatalog } from '../src/gacha.js'

// Current RewardManager.FilterSpecialSrc0601ddd5 routes hero/soul parents
// separately. AddVarItemsToFull0601ddd6 adds only displayItems to normal cards.
const fullCards = (rewards) =>
    rewards.flatMap((reward) => ([1, 9].includes(reward.itemtype) ? (reward.display_items ?? []) : [reward]))

test('current selected soul and new-player hero rewards expose actual owned profiles to the normal reward-card consumer', () => {
    const f = petModelFixture('reward-display-items-current')
    try {
        const box = f.tables.get('common_item').find((row) => row.useType === 28),
            choice = parseRewards(box.giftBagReward)[0],
            request = { itemid: box.id, num: 1, args: [String(choice.itemtype), String(choice.itemid)] },
            beforeStock = f.state().player.soulessence_infos.soulessences.length,
            decode = (packets, name) => {
                const entry = f.protocol.byName.get('CSProto' + name)
                return f.protocol.decode(entry.rsp, packets.find((packet) => packet.id === entry.id).payload)
            }
        f.store.transact(f.session.id, 0, (state) => {
            grantRewards(f.tables, state, [{ itemtype: 3, itemid: box.id, itemnum: 1 }])
        })
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (name, ...args) {
            if (name.replace(/^cs\./, '') === 'Rewards') throw Error('injected display-item reply failure')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.call('UseItem', request), /display-item reply failure/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.call('UseItem', request),
            reward = decode(packets, 'UseItem').rewards[0],
            cards = fullCards([reward])
        assert.equal(cards.length, 1, 'native normal-card list must not be empty after the real gift claim')
        assert.equal(cards[0].itemtype, 9)
        assert.equal(cards[0].itemid, choice.itemid)
        assert.equal(cards[0].itemnum, 1)
        assert.equal(cards[0].guid, reward.guid)
        assert.equal(
            cards[0].display_items?.length ?? 0,
            0,
            'display metadata must not recursively duplicate the parent',
        )
        assert.equal(f.state().player.soulessence_infos.soulessences.length, beforeStock + 1)
        const syncId = f.protocol.byName.get('CSProtoSyncPlayerData').id,
            replyId = f.protocol.byName.get('CSProtoUseItem').id,
            synced = packets
                .filter((packet) => packet.id === syncId)
                .flatMap(
                    (packet) =>
                        f.protocol.decode(f.protocol.byId.get(syncId).rsp, packet.payload).soulessence_infos
                            ?.soulessences ?? [],
                )
        assert(synced.some((item) => String(item.guid) === reward.guid && item.id === cards[0].itemid))
        assert(
            packets.findIndex((packet) => packet.id === syncId) < packets.findIndex((packet) => packet.id === replyId),
        )

        const catalog = new GachaCatalog(f.tables),
            config = catalog.configuration(9001),
            hero = parseRewards(f.tables.get('gacha_pool').find((row) => row.gachaId === config.gachaId).hero_SSR)[0],
            count = f.state().player.heros_info.heros.length
        f.store.transact(f.session.id, 0, (state) => {
            catalog.snapshot(state, config.gachaId)
            // Trusted eligibility checkpoint, not50 simulated observations.
            catalog.state(state, config).gacha_pool.pool_draw_count = config.selfChoose
        })
        const heroPackets = f.call('GachaGetNewPlayerHero', {
                pool_id: config.gachaId,
                item_id_repeated: [hero.itemid],
            }),
            selected = decode(heroPackets, 'GachaGetNewPlayerHero'),
            heroCards = fullCards(selected.rewards.rewards)
        assert.equal(heroCards.length, 1)
        assert.equal(heroCards[0].itemtype, 1)
        assert.equal(heroCards[0].itemid, hero.itemid)
        assert.equal(heroCards[0].itemnum, 1)
        assert.equal(f.state().player.heros_info.heros.length, count + 1, 'display items must not grant a second hero')
        assert(f.state().player.heros_info.heros.some((row) => row.guid === heroCards[0].guid))
        const heroSync = heroPackets
            .filter((packet) => packet.id === syncId)
            .flatMap(
                (packet) => f.protocol.decode(f.protocol.byId.get(syncId).rsp, packet.payload).heros_info?.heros ?? [],
            )
        assert(heroSync.some((row) => row.guid === heroCards[0].guid && row.conf_id === hero.itemid))
        assert(
            heroPackets.findIndex((packet) => packet.id === syncId) <
                heroPackets.findIndex(
                    (packet) => packet.id === f.protocol.byName.get('CSProtoGachaGetNewPlayerHero').id,
                ),
        )
        assert.equal(selected.rewards.rewards[0].full_resonance, undefined, 'do not invent a max-resonance state')
        const repeated = decode(
            f.call('GachaGetNewPlayerHero', { pool_id: config.gachaId, item_id_repeated: [hero.itemid] }),
            'GachaGetNewPlayerHero',
        )
        assert.deepEqual(repeated.rewards.rewards, [])
    } finally {
        f.store.close()
    }
})
