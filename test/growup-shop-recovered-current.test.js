import test from 'node:test'
import assert from 'node:assert/strict'
import sample from './fixtures/growup-shop-recovered-20261220.json' with { type: 'json' }
import colors from './fixtures/growup-shop-colors-201-current.json' with { type: 'json' }
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { growupShopBenefit } from '../src/growup-shop-benefits.js'
import { growupShopSnapshot } from '../src/growup-shop.js'
import { grantGrowupStatus } from '../src/growup-status-charges.js'

function fixture(name, goods) {
    const f = endingRewardFixture(name)
    f.checkpoint()
    if (f.store.layoutVersion === 5) f.store.setOnline(f.session.id, true, f.session.token)
    f.store.transact(f.session.id, 0, (state) => {
        const entry = state.activities[60002],
            g = entry.growup
        // Current day8 leaf with admitted earlier examinations; not a replay
        // of eight days, nor a completion written into a real player's save.
        Object.assign(g, {
            cur_stage: 3,
            cur_growup_stage: 8,
            cur_growup_trail_stage: 2,
            action_count: 0,
            cur_cost_expedition_count: 3,
            growup_status: [],
            assist_chars: [],
        })
        g.growup_stamina.stamina = 90
        g.growup_mood.mood_level = 2
        for (const attr of g.growup_train_attr) attr.attr_value = 100
        for (const option of g.train_options) option.assist_char_ids = []
        entry.growupShop = {
            version: 1,
            system_id: 60002,
            run_guid: g.guid,
            day: 8,
            goods: goods.map((id) => ({ id, start_sell_day: 8, is_sold: false })),
            counts: [],
            replies: {},
        }
        Object.assign(entry.growupRuntime, {
            eventsPreparedDay: 8,
            eventsDay: 8,
            cycle: `${g.guid}:3:8:0`,
        })
    })
    f.game.rng = (maximum) => maximum - 1
    f.store.flushPending()
    return f
}

const activityView = (f, frames) => {
    const entry = f.protocol.byName.get('CSProtoActivitySync'),
        frame = frames.find((packet) => packet.id === entry.id)
    assert(frame)
    return f.protocol.decode(entry.rsp, frame.payload).activitys.find((row) => row.id === 60002).data.grow_up
}

test('10435 recovers the captured middle straw upgrade with rollback, one payment and current cumulative training EXP', () => {
    const observed = sample.purchases.find((row) => row.goodId === 92),
        old = observed.before.growup.trainOptions.find((row) => row.trainOptionId === 2),
        expected = observed.after.growup.trainOptions.find((row) => row.trainOptionId === 2),
        f = fixture('recovered-middle-straw', [92])
    try {
        assert.equal(sample.authority, 'official-capture-user-confirmed')
        f.store.transact(f.session.id, 0, (state) => {
            const option = state.activities[60002].growup.train_options.find((row) => row.train_option_id === 2)
            option.train_lv = old.trainLv
            option.train_exp = old.trainExp
        })
        f.store.flushPending()
        const price = growupShopSnapshot(f.tables, f.entry(), 60002, 60002)
                .datas.flatMap((row) => row.data)
                .find((row) => row.id === 92).cost,
            before = f.state(),
            sqlBefore = committedPlayer(f.store, f.session.id),
            request = f.protocol.byName.get('CSProtoActivityGrowUpShopBuyReq'),
            frame = {
                id: request.id,
                seq: 60000,
                payload: f.protocol.encode(request.req, { activity_id: 60002, good_id: 92 }),
            },
            shop = f.protocol.byName.get('CSProtoSyncGrowupShopData'),
            encode = f.protocol.encode
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (
                type === shop.rsp &&
                value.datas.some((row) => row.data.some((item) => item.id === 92 && item.is_sold))
            ) {
                intercepted = true
                throw Error('recovered-shop-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /recovered-shop-codec/)
            assert(intercepted, 'the benefit and sold state were produced before the injected codec failure')
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), sqlBefore)
        f.store.db.exec(
            "CREATE TEMP TRIGGER recovered_shop_fail BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'recovered-shop-sql'); END",
        )
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /recovered-shop-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER recovered_shop_fail')
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), sqlBefore)
        const packets = f.game.dispatch(f.session, frame),
            option = f.entry().growup.train_options.find((row) => row.train_option_id === 2)
        assert.equal(option.train_lv, expected.trainLv)
        assert.equal(option.train_exp, expected.trainExp)
        assert.equal(
            f.entry().growupFinance.data.cur_money,
            before.activities[60002].growupFinance.data.cur_money - price,
        )
        assert.equal(f.entry().growup.growup_train_exp, before.activities[60002].growup.growup_train_exp)
        assert.equal(f.entry().growup.action_count, 0)
        assert.equal(f.entry().growupShop.goods.find((row) => row.id === 92).is_sold, true)
        const trainSync = f.protocol.byName.get('CSProtoSyncGrowUpTrainOptionData')
        assert(packets.some((packet) => packet.id === trainSync.id))
        const settled = f.state()
        f.game.dispatch(f.session, frame)
        assert.deepEqual(f.state(), settled, 'a retry does not upgrade again or add another bill')
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.activities[60002], settled.activities[60002])
        for (const id of [13, 92]) {
            const good = f.tables.get('game_events_cul_shop').find((row) => row.id === id)
            assert.deepEqual(growupShopBenefit(f.tables, good), [
                { kind: 'train-experience', option: 2, amount: 3, requiresLevel: 2 },
            ])
        }
    } finally {
        f.store.close()
    }
})

test('10435 captured day eight paints apply travel gain but publish shop deltas and charge current prices', () => {
    const rows = colors.shopObservations,
        story = colors.interveningPurchase
    const f = fixture('growup-market-colors', [...rows.map((r) => r.goodId), story.goodId])
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const entry = s.activities[60002],
                g = entry.growup
            assert.equal(g.cur_starting_id, rows[0].startingId)
            assert.equal(g.cur_growup_stage, rows[0].day)
            entry.growupFinance.data.cur_money = colors.initialMoney
            for (const id of colors.statusIds)
                grantGrowupStatus(
                    g,
                    f.tables.get('game_events_cul_status').find((row) => row.statusID === id),
                    entry,
                )
            for (const r of rows) g.growup_train_attr.find((a) => a.attr_id === r.attrId).attr_value = r.before.value
        })
        const sequence = [...rows, story].sort((a, b) => a.requestLine - b.requestLine)
        for (const row of sequence) {
            const frames = f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: row.goodId })
            const packet = frames.find((p) => p.id === 10417)
            if (row === story) {
                assert.equal(packet, undefined)
                assert.equal(f.entry().growupFinance.data.cur_money, story.money)
                continue
            }
            const delta = f.protocol.decode(f.protocol.byId.get(10417).rsp, packet.payload)
            assert.equal(delta.change_type, 4)
            assert.deepEqual(delta.growup_attr_change, [{ attr_id: row.attrId, attr_value: row.actual }])
            const entry = f.entry()
            assert.equal(entry.growupFinance.data.cur_money, row.after.money)
            assert.equal(
                entry.growup.growup_train_attr.find((a) => a.attr_id === row.attrId).attr_value,
                row.after.value,
            )
        }
    } finally {
        f.store.close()
    }
})

test('10435 grants captured story statuses and training multiplies reductions, consumes one use and expires the one-day effect', () => {
    const f = fixture('recovered-story-statuses', [148, 153])
    try {
        // A trusted previous wanted-count checkpoint. Exercise both current
        // type24 and type63 multipliers without replaying ten wanted events.
        f.store.transact(f.session.id, 0, (state) => {
            const entry = state.activities[60002],
                g = entry.growup,
                row = f.tables.get('game_events_cul_status').find((status) => status.statusID === 20140)
            grantGrowupStatus(g, row, entry)
            g.growup_status.find((status) => status.status_id === 20140).cur_count = 10
        })
        for (const id of [148, 153]) {
            const observed = sample.purchases.find((row) => row.goodId === id),
                old = new Set(observed.before.growup.growupStatus.map((row) => row.statusId)),
                expected = observed.after.growup.growupStatus.find((row) => !old.has(row.statusId)),
                packets = f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: id }),
                status = activityView(f, packets).growup_status.find((row) => row.status_id === expected.statusId)
            assert.deepEqual(status, {
                status_id: expected.statusId,
                cur_duration_time: expected.curDurationTime,
                cur_enable_time: expected.curEnableTime,
                cur_count: expected.curCount,
            })
        }
        const before = structuredClone(f.entry().growup),
            train = { activity_id: 60002, train_option_id: 1 },
            stamina = () => f.entry().growup.growup_stamina.stamina,
            attribute = () => f.entry().growup.growup_train_attr.find((row) => row.attr_id === 201).attr_value
        const frames = f.call('ActivityGrowUpTrainReq', train)
        assert.deepEqual(
            frames.map((p) => p.id).filter((id) => [10400, 10413, 10417].includes(id)),
            [10400, 10413, 10417],
        )
        const delta = f.protocol.decode(f.protocol.byId.get(10417).rsp, frames.find((row) => row.id === 10417).payload)
        assert.equal(delta.change_type, 1)
        assert.equal(delta.growup_attr_change.find((row) => row.attr_id === 201).attr_value, 19)
        assert.equal(before.growup_stamina.stamina - stamina(), 8, '20 cost ×50% ×85%, truncated toward zero')
        assert.equal(attribute() - before.growup_train_attr.find((row) => row.attr_id === 201).attr_value, 19)
        assert(
            !f.entry().growup.growup_status.some((row) => row.status_id === 20076),
            'one actual training consumes the charged benefit',
        )
        const nextAttribute = attribute()
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(attribute() - nextAttribute, 13, 'the expired charge cannot amplify another training')
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(f.entry().growup.cur_growup_stage, 9)
        assert(
            !f.entry().growup.growup_status.some((row) => row.status_id === 20071),
            'one-day reduction expires at the real day boundary',
        )
        const afterExpiry = stamina()
        f.call('ActivityGrowUpTrainReq', train)
        assert.equal(afterExpiry - stamina(), 17, 'the remaining wanted-count multiplier still applies')
        for (const [id, statusId] of [
            [69, 20071],
            [74, 20076],
            [76, 20078],
            [79, 20081],
        ]) {
            const good = f.tables.get('game_events_cul_shop').find((row) => row.id === id)
            assert.deepEqual(growupShopBenefit(f.tables, good), [{ kind: 'status', id: statusId }])
        }
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.activities[60002], f.entry())
    } finally {
        f.store.close()
    }
})
