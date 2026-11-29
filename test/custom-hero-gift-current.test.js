import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables)
function fixture(name) {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1,
        last = []
    const frame = (name, data = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return { id: e.id, seq: seq++, payload: protocol.encode(e.req, data) }
    }
    const dispatch = (packet) => {
        last = game.dispatch(session, packet)
        const e = protocol.byId.get(packet.id)
        return protocol.decode(e.rsp, last.find((p) => p.id === packet.id).payload)
    }
    const call = (name, data) => dispatch(frame(name, data))
    call('EnterGame', { open_id: name })
    return {
        protocol,
        store,
        session,
        frame,
        dispatch,
        call,
        packets: () => last,
        state: () => store.load(session.id).state,
        saved: () => store.load(session.id),
        gm: (command) => call('GMCommand', { command: Buffer.from(command).toString('base64') }),
    }
}
const stock = (f, id) =>
    f
        .state()
        .player.sbag_infos.items.filter((item) => item.itemid === id)
        .reduce((sum, item) => sum + item.itemnum, 0)
const hero = (f, id) => f.state().player.heros_info.heros.filter((hero) => hero.conf_id === id && !hero.trail)

// Current PageBagChoose passes Rewards to RewardManager synchronously. Keep a
// bounded receiver cache to verify prerequisites before that actual callback;
// this is not Unity rendering or a claim that the real UI was exercised.
function consumeHeroResult(f, ackId, expectedId) {
    const cached = new Map(),
        attributes = new Set()
    let shown = 0
    for (const packet of f.packets()) {
        const e = f.protocol.byId.get(packet.id),
            value = e.rsp ? f.protocol.decode(e.rsp, packet.payload) : {}
        if (e.name === 'CSProtoSyncPlayerData')
            for (const row of value.heros_info?.heros ?? []) cached.set(row.guid, row)
        if (e.name === 'CSProtoHeroAttrInfoSync') for (const row of value.heros ?? []) attributes.add(row.hero_guid)
        if (packet.id === ackId)
            for (const reward of value.rewards ?? [])
                if (reward.itemtype === 1) {
                    assert.equal(
                        cached.get(reward.guid)?.conf_id,
                        reward.itemid,
                        'new hero profile must precede selector callback',
                    )
                    assert(attributes.has(reward.guid), 'battle data must precede selector callback')
                    assert.equal(reward.itemid, expectedId)
                    shown++
                }
    }
    assert.equal(shown, 1)
}

test('current29 selector grants the requested visible hero before6030 and locally converts an owned repeat without gacha currency', () => {
    const f = fixture('hero-selector-single'),
        id = 102001,
        box = tables.find('common_item', 1520902)
    try {
        assert.equal(box.useType, 29)
        assert(box.giftBagReward.split('|').includes(`1#${id}#1`))
        assert.equal(
            tables.get('drop').find((row) => row.dropId === Number(box.useFunction) && row.itemId === id).weight,
            0,
            'a random-drop weight must not remove a visible selector choice',
        )
        assert.equal(hero(f, id).length, 0)
        f.gm('item 1520902 2')
        const coins = [stock(f, 502000), stock(f, 502001)]
        const reward = f.call('UseItem', { itemid: box.id, num: 1, args: ['1', String(id)] })
        assert.equal(reward.rewards.find((row) => row.itemtype === 1).itemid, id)
        consumeHeroResult(f, 6030, id)
        assert.equal(hero(f, id).length, 1)
        assert.equal(stock(f, box.id), 1)
        const [gradeId, gradeNum] = tables.find('hero', id).gradeUpItem.split('|')[0].split('#').map(Number),
            before = stock(f, gradeId)
        const repeat = f.call('UseItem', { itemid: box.id, num: 1, args: ['1', String(id)] })
        assert.deepEqual(
            repeat.rewards.map(({ itemtype, itemid, itemnum }) => ({ itemtype, itemid, itemnum })),
            [{ itemtype: 3, itemid: gradeId, itemnum: gradeNum }],
        )
        assert.equal(stock(f, gradeId), before + gradeNum)
        assert.equal(hero(f, id).length, 1)
        assert.equal(f.state().heroAcquisitionCounts[id], 2)
        assert.deepEqual([stock(f, 502000), stock(f, 502001)], coins)
        assert.equal(stock(f, box.id), 0)
    } finally {
        f.store.close()
    }
})

test('current29 mixed batch publishes final inventory and rolls back invalid selections or a late reward encoding failure', () => {
    const f = fixture('hero-selector-batch'),
        id = 107002,
        stamina = tables
            .get('common_item')
            .find((row) => row.type === 100 && Number(String(row.useFunction).split('|')[0]) > 0)
    try {
        assert.equal(hero(f, id).length, 0)
        f.gm('item 1520903 1')
        f.gm(`item ${stamina.id} 1`)
        f.store.transact(f.session.id, 0, (state) => {
            state.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val = '0'
        })
        const before = f.saved()
        assert.throws(
            () =>
                f.call('BatchUseItem', {
                    items: [
                        { itemid: stamina.id, num: 1 },
                        { itemid: 1520903, num: 1, args: ['1', '102001'] },
                    ],
                }),
            { code: ErrorCode.SelectGiftItemNotExist },
        )
        assert.deepEqual(f.saved(), before)
        const packet = f.frame('BatchUseItem', {
                items: [
                    { itemid: stamina.id, num: 1 },
                    { itemid: 1520903, num: 1, args: ['1', String(id)] },
                ],
            }),
            encode = f.protocol.encode
        f.protocol.encode = function (name, value) {
            if (name === f.protocol.byId.get(packet.id).rsp) throw Error('hero-selector-codec')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => f.dispatch(packet), /hero-selector-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.saved(), before)
        f.dispatch(packet)
        consumeHeroResult(f, 6038, id)
        for (const wire of f.packets())
            if (wire.id === 5008) {
                const value = f.protocol.decode(f.protocol.byId.get(wire.id).rsp, wire.payload)
                if (value.heros_info?.heros)
                    assert(
                        value.heros_info.heros.some((row) => row.conf_id === id),
                        'no stale full-player snapshot may follow the reward',
                    )
                if (value.attr_infos?.attrs)
                    assert.equal(
                        value.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val,
                        String(Number(String(stamina.useFunction).split('|')[0])),
                    )
            }
        assert.equal(stock(f, 1520903), 0)
        assert.equal(stock(f, stamina.id), 0)
        assert.equal(hero(f, id).length, 1)
    } finally {
        f.store.close()
    }
})
