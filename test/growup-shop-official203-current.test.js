import test from 'node:test'
import assert from 'node:assert/strict'
import sample from './fixtures/growup60002-official-20261219.json' with { type: 'json' }
import { endingRewardFixture } from './growup-ending-reward-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { grantGrowupStatus } from '../src/growup-status-charges.js'
import { growupShopBenefit, applyGrowupShopBenefits } from '../src/growup-shop-benefits.js'
import { localGrowupShopTypes } from '../src/growup-shop-availability.js'

test('official203 shop pays25 stamina and applies observed EVENT attributes with one payment, rollback and bounded scope', () => {
    const f = endingRewardFixture('shop-official203')
    const checkpoint = (observation) =>
        f.store.transact(f.session.id, 0, (state) => {
            const entry = state.activities[60002],
                g = entry.growup
            Object.assign(g, {
                cur_stage: observation.stage,
                cur_growup_stage: observation.day,
                action_count: observation.actionCount,
                cur_growup_trail_stage: 0,
                cur_cost_expedition_count: 3,
                growup_train_attr: structuredClone(observation.before.growup_train_attr),
                growup_stamina: structuredClone(observation.before.growup_stamina),
                growup_mood: structuredClone(observation.before.growup_mood),
                growup_status: [],
            })
            // Trusted leaf checkpoint: offered good and recorded wallet at this
            // operation. It does not replay twelve days or fabricate a victory.
            entry.growupFinance.data = structuredClone(observation.creditBefore)
            entry.growupShop = {
                version: 1,
                system_id: 60002,
                run_guid: g.guid,
                day: observation.day,
                goods: [{ id: observation.goodId, start_sell_day: observation.day, is_sold: false }],
                counts: [],
                replies: {},
            }
            Object.assign(entry.growupRuntime, {
                eventsPreparedDay: observation.day,
                eventsDay: observation.day,
                cycle: `${g.guid}:${g.cur_stage}:${g.cur_growup_stage}:${g.action_count}`,
            })
            if (observation.kind === 'attributes')
                grantGrowupStatus(
                    g,
                    f.tables
                        .get('game_events_cul_status')
                        .find((row) => row.statusID === observation.status && row.activityid === 60002),
                    entry,
                )
        })
    try {
        assert.deepEqual(
            localGrowupShopTypes(f.tables, { cur_starting_id: 201, cur_stage: 1, cur_growup_stage: 2 }, 60002),
            [2, 4],
        )
        assert.deepEqual(
            [
                ...new Set(
                    localGrowupShopTypes(f.tables, { cur_starting_id: 203, cur_stage: 1, cur_growup_stage: 2 }, 60002),
                ),
            ].sort(),
            [2, 3, 4, 5, 6, 7, 8],
        )
        f.ready()
        f.call('CultTrialSwitchStep', { activity_id: 60002, trial_id: 311 })
        f.call('WorldPoint', { point_id: 0 })
        f.restart(203)
        f.call('ActivityGrowUpEnterReq', { activity_id: 60002 })
        f.call('EnterWorldMap', { map_id: f.game.activities.growup.config(60002).sceneID, point_id: 0 })
        const food = sample.shopObservations.find((row) => row.goodId === 36)
        checkpoint(food)
        const protocol = f.protocol.byName.get('CSProtoActivityGrowUpShopBuyReq'),
            frame = {
                id: protocol.id,
                seq: 70011,
                payload: f.protocol.encode(protocol.req, { activity_id: 60002, good_id: 36 }),
            },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === protocol.rsp) throw Error('shop203-observation-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /shop203-observation-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = f.game.dispatch(f.session, frame)
        assert(packets.some((packet) => packet.id === 10400))
        assert.equal(f.entry().growup.growup_stamina.stamina, food.after.growup_stamina.stamina)
        assert.equal(f.entry().growupFinance.data.cur_money, food.creditAfter.cur_money)
        f.game.dispatch(f.session, frame)
        assert.equal(f.entry().growup.growup_stamina.stamina, 65)
        assert.equal(f.entry().growupFinance.data.cur_money, 1050)
        const attribute = sample.shopObservations.find((row) => row.goodId === 32)
        checkpoint(attribute)
        const purchase = f.call('ActivityGrowUpShopBuyReq', { activity_id: 60002, good_id: 32 })
        assert.deepEqual(
            purchase.map((p) => p.id).filter((id) => [10400, 10435, 10417].includes(id)),
            [10400, 10435, 10417],
        )
        const delta = f.protocol.decode(f.protocol.byId.get(10417).rsp, purchase.find((p) => p.id === 10417).payload)
        assert.equal(delta.change_type, 4)
        const shop = f.protocol.decode(f.protocol.byId.get(10434).rsp, purchase.find((p) => p.id === 10434).payload)
        const oil = shop.datas.flatMap((row) => row.data ?? []).find((item) => item.id === 32)
        assert.equal(oil.state, 1)
        assert.equal(oil.is_sold, true)
        const heart = (data) => data.growup_train_attr.find((row) => row.attr_id === 201).attr_value
        assert.deepEqual(delta.growup_attr_change, [
            { attr_id: 201, attr_value: heart(attribute.after) - heart(attribute.before) },
        ])
        assert.equal(
            f.entry().growup.growup_train_attr.find((row) => row.attr_id === 201).attr_value,
            attribute.after.growup_train_attr.find((row) => row.attr_id === 201).attr_value,
        )
        assert.equal(f.entry().growupFinance.data.cur_money, attribute.creditAfter.cur_money)
        f.store.flushPending()
        const persisted = committedPlayer(f.store, f.session.id).persisted.activities[60002]
        assert.equal(persisted.growupFinance.data.cur_money, attribute.creditAfter.cur_money)
        // The other two captured dishes share the same observed scoped base;
        // outside this opening the approved description-based LOCAL rule remains.
        for (const id of [37, 38]) {
            const observation = sample.shopObservations.find((row) => row.goodId === id)
            const g = {
                ...structuredClone(f.entry().growup),
                growup_status: [],
                growup_stamina: { stamina: 40, max_stamina: 100 },
            }
            applyGrowupShopBenefits(
                f.game.activities.growup,
                { growup: g },
                60002,
                growupShopBenefit(f.tables, f.tables.find('game_events_cul_shop', id)),
                () => 0,
            )
            assert.equal(g.growup_stamina.stamina, 40 + observation.amount)
        }
        const outside = {
            ...structuredClone(f.entry().growup),
            cur_starting_id: 202,
            growup_status: [],
            growup_stamina: { stamina: 40, max_stamina: 100 },
        }
        applyGrowupShopBenefits(
            f.game.activities.growup,
            { growup: outside },
            60002,
            growupShopBenefit(f.tables, f.tables.find('game_events_cul_shop', 36)),
            () => 0,
        )
        assert.equal(outside.growup_stamina.stamina, 70)
    } finally {
        f.store.close()
    }
})
