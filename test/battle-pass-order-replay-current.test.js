import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { configTime } from '../src/time-definitions.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { parseRewards } from '../src/rewards.js'

test('current offline premium purchase and upgrade publish new-order cues once while receipt replays only refresh current entitlement', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        season = tables.get('battle_pass')[0],
        now = configTime(season.startTime) + 60,
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'battle-pass-order-current-')),
        file = path.join(directory, 'private.sqlite'),
        name = 'battle-pass-order-replay-current'
    assert(now < configTime(season.endTime))
    let store,
        game,
        session,
        sequence = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now, offlinePayments: true })
            session = {}
            call('EnterGame', { open_id: name })
        },
        call = (name, request = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: sequence++,
                payload: e.req ? protocol.encode(e.req, request) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        ledger = () => prepareBattlePass(tables, state(), now).ledger,
        decode = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload),
        order = (nonce, id) => ({
            purchase_sdk_id: id,
            buy_count: 1,
            product_id: 'lurukaps-offline:' + nonce + ':current-sku',
            amount: '0',
        }),
        stock = (s, id) => s.player.sbag_infos.items.filter((r) => r.itemid === id).reduce((n, r) => n + r.itemnum, 0)
    try {
        build()
        assert.equal(state().starterProfile.mode, 'normal')
        const basic = order('current-premium-basic', season.advancedSdkId),
            upgrade = order('current-premium-upgrade', season.upgradeSdkId),
            before = state(),
            first = call('NonMallCreatePayOrder', basic),
            initialReward = parseRewards(season.advancedReward),
            diamond = initialReward
                .filter((r) => r.itemtype === 10 && r.itemid === 1)
                .reduce((n, r) => n + r.itemnum, 0)
        assert.equal(ledger().pay_state, 1)
        assert.equal(state().player.basic_info.diamond, before.player.basic_info.diamond + diamond)
        assert.deepEqual(ledger().paid, [])
        assert(first.some((p) => p.id === 18008))
        assert.equal(decode(first, 18048).battlepass_data.rewards.rewards[0].itemnum, diamond)
        assert.equal(decode(first, 18038).purchase_sdk_id, 0, 'offline callback does not launch a real SDK product')
        assert.equal(state().mall.popupQueue.length, 0)
        const beforeUpgrade = state(),
            previousLevel = ledger().level,
            saved = store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
            encode = protocol.encode
        protocol.encode = function (type, value) {
            if (type === protocol.byId.get(18048).rsp && value.battlepass_data)
                throw new Error('premium upgrade popup codec failure')
            return encode.call(this, type, value)
        }
        assert.throws(() => call('NonMallCreatePayOrder', upgrade), /premium upgrade popup codec failure/)
        protocol.encode = encode
        assert.deepEqual(state(), beforeUpgrade)
        assert.deepEqual(
            store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
            saved,
        )
        const upgraded = call('NonMallCreatePayOrder', upgrade),
            paid = ledger(),
            expectedLevel = Math.min(
                prepareBattlePass(tables, state(), now).season.maxLevel,
                previousLevel + season.luxuryLevelReward,
            ),
            originalOrderId = decode(upgraded, 18038).order_id
        assert.equal(paid.pay_state, 2)
        assert.equal(paid.level, expectedLevel)
        assert.equal(decode(upgraded, 18008).up_level, season.luxuryLevelReward)
        assert(upgraded.some((p) => p.id === 18048))
        assert.equal(
            state().player.basic_info.diamond,
            before.player.basic_info.diamond + diamond,
            'upgrade does not grant the initial currency twice',
        )
        for (const reward of parseRewards(season.luxuryReward)) {
            if (reward.itemtype === 3)
                assert.equal(stock(state(), reward.itemid) - stock(beforeUpgrade, reward.itemid), reward.itemnum)
            if (reward.itemtype === 26) assert(state().playerCardItems.some((r) => r.config === reward.itemid))
        }
        assert.equal(paid.premiumOrders.length, 2)
        const stable = state(),
            replay = call('NonMallCreatePayOrder', upgrade)
        assert.equal(decode(replay, 18038).order_id, originalOrderId)
        assert.equal(decode(replay, 18005).pay_state, 2)
        assert.equal(decode(replay, 18005).level, paid.level)
        assert(
            !replay.some((p) => p.id === 18008),
            'receipt replay must not re-arm the current client new-upgrade animation flag',
        )
        assert(!replay.some((p) => p.id === 18048), 'already consumed popup is not requeued')
        assert.deepEqual(state().playerCardItems, stable.playerCardItems)
        assert.deepEqual(state().player.sbag_infos, stable.player.sbag_infos)
        assert.equal(state().player.basic_info.diamond, stable.player.basic_info.diamond)
        assert.deepEqual(ledger(), paid)
        const basicReplay = call('NonMallCreatePayOrder', basic)
        assert.equal(
            decode(basicReplay, 18005).pay_state,
            2,
            'old basic receipt cannot downgrade the upgraded client state',
        )
        assert(!basicReplay.some((p) => p.id === 18008))
        store.close()
        store = undefined
        build()
        const coldReplay = call('NonMallCreatePayOrder', upgrade)
        assert(!coldReplay.some((p) => p.id === 18008 || p.id === 18048))
        assert.equal(decode(coldReplay, 18005).pay_state, 2)
        assert.deepEqual(ledger(), paid)
    } finally {
        store?.close()
        assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
