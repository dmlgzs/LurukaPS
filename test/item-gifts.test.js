import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { itemGiftRewards } from '../src/item-gifts.js'
import { grantRewards } from '../src/rewards.js'
import { bagItems, setCurrency } from './helpers/valid-player-data.js'
const config = configuration(),
    tables = new Tables(config.tables),
    protocol = new Protocol(config.base)
function setup(items) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, request) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, pushSeq: 0, payload: protocol.encode(e.req, request) })
    }
    call('EnterGame', { open_id: 'gift-test' })
    store.transact(session.id, 0, (state) => {
        state.player.sbag_infos.items = bagItems(items)
        setCurrency(state, 'gold', 0)
    })
    return { store, session, call, game, state: () => store.load(session.id).state }
}
function reply(packets, id = 6038) {
    const index = packets.findIndex((p) => p.id === id)
    assert.ok(index >= 0)
    return protocol.decode('Rewards', packets[index].payload)
}

test('a reward batch scans each GUID namespace once, then checks both bags afresh on the next call', () => {
    let accessoryReads = 0,
        soulReads = 0
    const ornaments = [
        {
            get guid() {
                accessoryReads++
                return 71
            },
        },
    ]
    const soullist = [
        {
            id: 10196,
            get guid() {
                soulReads++
                return 31
            },
        },
    ]
    const state = {
        ornaments,
        nextOrnamentGuid: 2,
        nextEssenceGuid: 80,
        player: { soulessence_infos: { soulessences: soullist } },
    }
    const soul = { itemtype: 9, itemid: 10196, itemnum: 1 }
    const accessory = { itemtype: 33, itemid: 91110111, itemnum: 1 }
    const grant = () =>
        grantRewards(tables, state, [soul, accessory, soul, accessory], 0, { randomInt: () => 0 }).map(
            (row) => row.guid,
        )
    assert.deepEqual(grant(), ['80', '72', '81', '73'])
    assert.deepEqual([soulReads, accessoryReads], [1, 1])
    ornaments.push({ guid: 101 })
    soullist.push({ guid: 201, id: 10196 })
    assert.deepEqual(grant(), ['202', '102', '203', '103'])
    assert.deepEqual([soulReads, accessoryReads], [2, 2])
    assert.equal(state.nextEssenceGuid, 204)
    assert.equal(state.nextOrnamentGuid, 104)
})
// Exercise real grants and rollback near capacity without creating thousands
// of unrelated instances. Only this fixture sees the smaller game-table caps.
function withFreeSlots(c, accessories, souls, run) {
    const state = c.state()
    const limits = new Map([
        ['BAG_LIMIT_ACCESSORY', (state.ornaments?.length ?? 0) + accessories],
        ['BAG_LIMIT_SOULESSENCE', state.player.soulessence_infos.soulessences.length + souls],
    ])
    const game = tables
        .get('game')
        .map((row) => (limits.has(row.title) ? { ...row, value: String(limits.get(row.title)) } : row))
    const original = tables.get
    tables.get = function (name, ...args) {
        return name === 'game' ? game : original.call(this, name, ...args)
    }
    try {
        run()
    } finally {
        tables.get = original
    }
}

function equipmentReply(packets, id) {
    const result = reply(packets, id)
    const sync = packets
        .slice(
            0,
            packets.findIndex((p) => p.id === id),
        )
        .find((p) => p.id === 6029)
    assert(sync, 'the accessory cache must be ready before the gift callback')
    const { ornaments } = protocol.decode(protocol.byId.get(6029).rsp, sync.payload)
    assert.equal(ornaments.length, result.rewards.length)
    for (const reward of result.rewards) {
        const item = ornaments.find((row) => String(row.guid) === reward.guid)
        assert.equal(item.id, reward.itemid)
        const config = tables.find('accessory', item.id)
        assert.equal(reward.sort_arg1, config.rarity)
        assert.equal(reward.sort_arg2, config.type)
        assert.equal(reward.display_items.length, 1)
        const [card] = reward.display_items
        assert.deepEqual([card.itemtype, card.itemid, card.itemnum], [15, item.id, 1])
        assert(!card.guid || card.guid === '0')
    }
    return result
}
test('6030 and 6038 count all five equipment groups and protect the last slot across selections', () => {
    const c = setup([
        { itemid: 1520011, itemnum: 1 },
        { itemid: 1600040, itemnum: 2 },
    ])
    try {
        withFreeSlots(c, 6, 1, () => {
            const opened = equipmentReply(c.call('UseItem', { itemid: 1520011, num: 1 }), 6030)
            assert.equal(opened.rewards.length, 5)
            assert(opened.rewards.every((row) => row.itemtype === 15))
            const choices = tables
                .find('common_item', 1600040)
                .giftBagReward.split('|')
                .slice(0, 2)
                .map((token) => ({ itemid: 1600040, num: 1, args: token.split('#').slice(0, 2) }))
            const before = structuredClone(c.state())
            assert.throws(() => c.call('BatchUseItem', { items: choices }), { code: ErrorCode.OrnamentBagFull })
            assert.deepEqual(c.state(), before)
            const one = equipmentReply(c.call('BatchUseItem', { items: choices.slice(0, 1) }), 6038)
            assert.equal(one.rewards.length, 1)
            assert.equal(c.state().ornaments.length, before.ornaments.length + 1)
        })
    } finally {
        c.store.close()
    }
})

test('random memory boxes occupy one soul slot each and an overfull batch changes neither bag', () => {
    const c = setup([
        { itemid: 1810001, itemnum: 2 },
        { itemid: 1810002, itemnum: 1 },
    ])
    try {
        withFreeSlots(c, 1, 1, () => {
            const before = structuredClone(c.state())
            assert.throws(() => c.call('UseItem', { itemid: 1810001, num: 2 }), { code: ErrorCode.SoulEssenceBagFull })
            assert.throws(
                () =>
                    c.call('BatchUseItem', {
                        items: [
                            { itemid: 1810001, num: 1 },
                            { itemid: 1810002, num: 1 },
                        ],
                    }),
                { code: ErrorCode.SoulEssenceBagFull },
            )
            assert.deepEqual(c.state(), before)
            const packets = c.call('UseItem', { itemid: 1810001, num: 1 })
            const result = reply(packets, 6030)
            assert.equal(result.rewards.length, 1)
            assert.equal(result.rewards[0].itemtype, 9)
            const prior = packets
                .slice(
                    0,
                    packets.findIndex((p) => p.id === 6030),
                )
                .filter((p) => p.id === 5008)
                .map((p) => protocol.decode(protocol.byId.get(5008).rsp, p.payload))
            const instances = prior.flatMap((row) => row.soulessence_infos?.soulessences ?? [])
            assert.deepEqual(
                instances.map((row) => String(row.guid)),
                [result.rewards[0].guid],
            )
            assert(prior.every((row) => !row.heros_info))
            assert.equal(
                c.state().player.soulessence_infos.soulessences.length,
                before.player.soulessence_infos.soulessences.length + 1,
            )
        })
    } finally {
        c.store.close()
    }
})
test('talent material batch opens multiple choices from the same box and persists real inventory', () => {
    const c = setup([
        { itemid: 1520001, itemnum: 3 },
        { itemid: 9191, itemnum: 1 },
    ])
    try {
        const r = reply(
            c.call('BatchUseItem', {
                items: [
                    { itemid: 1520001, num: 2, args: ['3', '1530001'] },
                    { itemid: 1520001, num: 1, args: ['3', '1530002'] },
                    { itemid: 9191, num: 1 },
                ],
            }),
        )
        const s = c.state()
        assert.equal(r.src, 1)
        assert.equal(s.player.sbag_infos.items.find((i) => i.itemid === 1520001).itemnum, 0)
        assert.equal(s.player.sbag_infos.items.find((i) => i.itemid === 1530001).itemnum, 2)
        assert.equal(s.player.sbag_infos.items.find((i) => i.itemid === 1530002).itemnum, 1)
        const currentFixed = tables.find('common_item', 9191)
        const drops = tables.get('drop').filter((row) => row.dropId === Number(currentFixed.useFunction))
        assert.equal(drops.length, 1)
        assert.equal(drops[0].type, 10)
        assert.equal(drops[0].itemId, 2)
        assert.equal(drops[0].minValue, drops[0].maxValue)
        assert.equal(s.player.basic_info.gold, drops[0].minValue)
        assert.ok(r.rewards.some((i) => i.itemtype === 10 && i.itemid === 2 && i.itemnum === drops[0].minValue))
    } finally {
        c.store.close()
    }
})
test('6038 allocates a stack of selected eggs once and syncs every instance before the reply', () => {
    const c = setup([{ itemid: 1600050, itemnum: 4 }])
    try {
        const batch = { itemid: 1600050, num: 3, args: ['14', '50001001'] }
        assert.deepEqual(itemGiftRewards(tables, tables.find('common_item', batch.itemid), batch), [
            { itemtype: 14, itemid: 50001001, itemnum: 3 },
        ])
        const frames = c.call('BatchUseItem', { items: [batch, { ...batch, num: 1, args: ['14', '50001002'] }] })
        const result = reply(frames).rewards
        assert.deepEqual(
            result.map((r) => r.itemid),
            [50001001, 50001001, 50001001, 50001002],
        )
        assert.equal(new Set(result.map((r) => r.guid)).size, 4)
        const index = frames.findIndex((p) => p.id === 6518)
        assert(index >= 0 && index < frames.findIndex((p) => p.id === 6038))
        const synced = protocol.decode(protocol.byId.get(6518).rsp, frames[index].payload).egg_infos.eggs
        const state = c.state()
        for (const r of result) {
            assert.equal(r.itemnum, 1)
            for (const eggs of [synced, state.petEggs])
                assert(eggs.some((e) => e.configid === r.itemid && String(e.guid) === r.guid))
        }
        assert(!state.player.sbag_infos.items.some((row) => row.itemid === batch.itemid && row.itemnum > 0))
    } finally {
        c.store.close()
    }
})
test('single-use self-selection shares the batch executor and returns a real equipment identity', () => {
    const c = setup([{ itemid: 1520900, itemnum: 1 }])
    try {
        const r = reply(c.call('UseItem', { itemid: 1520900, num: 1, args: ['9', '10237'] }), 6030)
        assert.equal(r.rewards[0].itemtype, 9)
        assert.ok(r.rewards[0].guid)
        assert.ok(
            c
                .state()
                .player.soulessence_infos.soulessences.some(
                    (i) => String(i.guid) === r.rewards[0].guid && i.id === 10237,
                ),
        )
    } finally {
        c.store.close()
    }
})
test('independent random gift rolls use table weights and cannot be multiplied from one roll', () => {
    const item = tables.find('common_item', 9001)
    let roll = 0
    const requests = []
    const rewards = itemGiftRewards(tables, item, { num: 2, args: [] }, (max) => {
        requests.push(max)
        return roll++ === 0 ? 0 : max - 1
    })
    assert.equal(rewards.length, 2)
    assert.notEqual(rewards[0].itemid, rewards[1].itemid)
    assert.ok(requests.length >= 4)
})
test('every current selectable gift uses its own visible choice and configured quantity', () => {
    for (const item of tables.get('common_item').filter((r) => [3, 26].includes(r.useType) && r.giftBagReward))
        for (const token of item.giftBagReward.split('|')) {
            const [type, id, num] = token.split('#').map(Number)
            const rewards = itemGiftRewards(tables, item, { num: 2, args: [String(type), String(id)] }, () => 0)
            assert.equal(
                rewards.reduce((n, r) => n + r.itemnum, 0),
                num * 2,
            )
            assert.ok(rewards.every((r) => r.itemtype === type && r.itemid === id))
        }
})
test('invalid choices, argument shape, unsupported use types and later grant failure roll back the complete batch', () => {
    const c = setup([
        { itemid: 1520001, itemnum: 2 },
        { itemid: 9191, itemnum: 1 },
        { itemid: 9000, itemnum: 1 },
    ])
    try {
        for (const [items, code] of [
            [[{ itemid: 1520001, num: 1 }], ErrorCode.SelectGiftArgsSize],
            [[{ itemid: 1520001, num: 1, args: ['3', '400000'] }], ErrorCode.SelectGiftItemNotExist],
            [[{ itemid: 9191, num: 1, args: ['3', '400000'] }], ErrorCode.UseItemArgFail],
            [
                [
                    { itemid: 1520001, num: 1, args: ['3', '1530001'] },
                    { itemid: 9000, num: 1 },
                ],
                ErrorCode.GameConfig,
            ],
        ]) {
            const before = c.state()
            assert.throws(
                () => c.call('BatchUseItem', { items }),
                (e) => e.code === code,
            )
            assert.deepEqual(c.state(), before)
        }
    } finally {
        c.store.close()
    }
})
test('expired boxes and total stock aggregated across selections cannot be bypassed', () => {
    const c = setup([{ itemid: 1520001, itemnum: 1, deadtime: 1 }])
    try {
        const before = c.state()
        assert.throws(
            () => c.call('BatchUseItem', { items: [{ itemid: 1520001, num: 1, args: ['3', '1530001'] }] }),
            (e) => e.code === ErrorCode.ItemNotEnough,
        )
        assert.deepEqual(c.state(), before)
        c.store.transact(c.session.id, 0, (s) => {
            s.player.sbag_infos.items[0].deadtime = 0
        })
        const fresh = c.state()
        assert.throws(
            () =>
                c.call('BatchUseItem', {
                    items: [
                        { itemid: 1520001, num: 1, args: ['3', '1530001'] },
                        { itemid: 1520001, num: 1, args: ['3', '1530002'] },
                    ],
                }),
            (e) => e.code === ErrorCode.ItemNotEnough,
        )
        assert.deepEqual(c.state(), fresh)
    } finally {
        c.store.close()
    }
})
