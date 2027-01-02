import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ErrorCode } from '../src/error-codes.js'
import { configuration } from '../src/config.js'
import { mergeActivityReplay } from '../src/capture-import.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { achievementCatalogue } from '../src/achievements.js'
import { ActivityCatalog } from '../src/activities.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { grantRewards } from '../src/rewards.js'
import { jiyiModel } from '../src/jiyi-pavillion-tables.js'
import { OpeningSettings } from '../src/opening-settings.js'
import { ShopCatalog } from '../src/shops.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'

const config = configuration()
const protocol = new Protocol(config.base)
const tables = new Tables(config.tables)
const model = jiyiModel(tables)
const skip = model ? false : 'the loaded tables have no pavilion'
const monday = Date.UTC(2027, 0, 11, 4) / 1000
const activity_id = 12001

function harness(t, source = tables) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiyi-'))
    let now = monday,
        seq = 1,
        damage = 0,
        session = {}
    const store = new Store(path.join(dir, 'player.sqlite')),
        game = new Game(protocol, store, source, { clock: () => now, rng: () => 0 })
    t.after(() => {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
        })
    }
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload))
    const f = {
        store,
        call,
        read,
        // The client reads only the newest full sync.
        sync: (packets) => read(packets, 15931).at(-1)?.data[0]?.tower_aty_base,
        ask(name, request = {}, error = 0) {
            const send = () => call('JiyiPavillion' + name, { activity_id, ...request })
            if (error) return void assert.throws(send, { code: error }, name)
            const id = protocol.byName.get('CSProtoJiyiPavillion' + name).id
            f.packets = send()
            return read(f.packets, id).at(-1)
        },
        tick: () => game.tick(session.id, session) ?? [],
        state: () => store.load(session.id).state,
        ledger: () => f.state().jiyiPavillion,
        edit: (fn) => store.transact(session.id, 0, fn),
        advance: (seconds) => (now += seconds),
        login() {
            session = {}
            return call('EnterGame', { open_id: 'jiyi' })
        },
        money: (id) => Number(f.state().player.attr_infos.attrs.find((row) => row.attr_id === id)?.attr_val ?? 0),
        item: (id) =>
            f
                .state()
                .player.sbag_infos.items.filter((row) => row.itemid === id)
                .reduce((n, row) => n + row.itemnum, 0),
        grant: (...items) =>
            f.edit((s) =>
                grantRewards(
                    source,
                    s,
                    items.map(([itemtype, itemid, itemnum]) => ({ itemtype, itemid, itemnum })),
                ),
            ),
        start(guide = true) {
            f.login()
            f.edit((s) => {
                qualifyCurrentCombatWorld(source, s)
                s.player.basic_info.lv = 60
                fundCurrentCombatActors(source, s)
                s.taskRecords ??= []
                for (const task_id of [110303, 106015, ...(guide ? [900302] : [])])
                    s.taskRecords.push({ task_id, count: 1, time: now })
            })
            f.login()
            call('EnterWorldMap', { map_id: 101, point_id: 0 })
            call('MapLoadFinish')
        },
        order: (dish_id, price, extra = {}) => ({
            dish_id,
            dish_level: 1,
            price: { rewards: [{ itemtype: 10, itemid: 1101, itemnum: price }] },
            ...extra,
        }),
        operate(orders, extra = {}, error = 0) {
            const [{ u32 }] = read(call('JiyiPavillionOperateState', { u32: 1 }), 15944)
            return f.ask(
                'OperateFinish',
                {
                    orders,
                    check_code: u32,
                    order_events: orders.flatMap((_, order_index) => [
                        { event_type: 0, order_index },
                        { event_type: 1, order_index },
                    ]),
                    ...extra,
                },
                error,
            )
        },
        hero() {
            const m = f.state().player.group_mgrs.find((row) => row.type === 1)
            return m.groups.find((row) => row.id === m.cur_group).control
        },
        kill(objectId) {
            const ids = Object.keys(f.state().combat.entities).filter(
                (id) => Number(BigInt(id) & 0xffffffffn) === objectId,
            )
            now++
            return call('BattleInfoReduce', {
                base_time: String(now * 1000),
                uint64_dic: [f.hero(), ...ids],
                battle_info: ids.map((id, i) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: String(i + 2),
                        hp_change: -enemyDefinition(source, f.state(), id).max_hp,
                        dmg_inc_id: ++damage,
                        verify_info: { op_time: '0' },
                    },
                })),
            })
        },
    }
    return f
}

test('tables without the pavilion keep every part of it closed', (t) => {
    const closed = new Tables(config.tables)
    closed.cache.set('jiyi_pavillion_level', [])
    const f = harness(t, closed)
    f.start()
    assert.equal(jiyiModel(closed), null)
    assert.deepEqual(f.read(f.login(), 15931), [])
    assert.deepEqual(f.read(f.tick(), 15931), [])
    assert.equal(f.ledger(), undefined)
    f.ask('Upgrade', { entity_type: 1, entity_id: 1001 }, ErrorCode.JiyiPavillionNotOpen)
    f.ask('ExploreChallenge', { explore_id: 101 }, ErrorCode.JiyiPavillionNotOpen)
})

test('the guide opens the pavilion once and the first evening settles by its code', { skip }, (t) => {
    const f = harness(t)
    f.start(false)
    assert.deepEqual(f.read(f.tick(), 15931), [])
    f.edit((s) => s.taskRecords.push({ task_id: 900302, count: 1, time: 1 }))
    const opened = f.sync(f.tick())
    assert.deepEqual(opened.round, { round_id: 1, round_step: 1 })
    assert.deepEqual([f.money(1101), f.money(1102), f.item(319001), f.item(319007)], [50, 5, 16, 16])
    assert.equal(f.sync(f.tick()), undefined)
    f.login()
    assert.equal(f.money(1102), 5)

    // Leaving an evening sends nothing, so the round stays startable.
    f.call('JiyiPavillionOperateState', { u32: 1 })
    f.ask('OperateFinish', { check_code: 7 }, ErrorCode.JiyiPavillionOperateStepNotMatch)
    f.operate([f.order(1001, 500)], {}, ErrorCode.JiyiPavillionAtyDate)
    f.operate([f.order(1017, 5)], {}, ErrorCode.JiyiPavillionAtyDate)
    f.operate(Array(20).fill(f.order(1001, 5)), {}, ErrorCode.JiyiPavillionAtyDate)
    assert.deepEqual([f.money(1101), f.money(1102), f.item(319001)], [50, 5, 16])

    const reply = f.operate([f.order(1001, 7), f.order(1001, 6)])
    assert.deepEqual([reply.operate.history_sales, reply.operate.operate_count], ['13', 1])
    assert.deepEqual([f.money(1101), f.money(1102), f.item(319001)], [63, 4, 12])
    assert.equal(f.sync(f.packets).round.round_step, 2)
    const repeated = f.ask('OperateFinish', { check_code: f.ledger().receipt.code })
    assert.deepEqual(repeated, reply)
    assert.equal(f.money(1101), 63)

    f.ask('Upgrade', { entity_type: 1, entity_id: 1001 })
    f.ask('SettleFinish')
    f.ask('SettleFinish', {}, ErrorCode.JiyiPavillionSettleStepNotMatch)
    assert.deepEqual(f.sync(f.login()).round, { round_id: 2, round_step: 0 })
    assert.equal(f.sync(f.login()).building.level, 2)
})

test('an exploration fight passes its place, pays once and uses one period', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    f.operate([])
    f.ask('Upgrade', { entity_type: 1, entity_id: 1001 })
    f.ask('SettleFinish')
    f.ask('ExploreSweep', { explore_id: 101 }, ErrorCode.JiyiPavillionExploreStageNotPassed)
    f.ask('ExploreChallenge', { explore_id: 102 }, ErrorCode.JiyiPavillionExploreStageConditionInvalid)
    const back = f.state().world.map_id
    f.ask('ExploreChallenge', { explore_id: 101 })
    assert.equal(f.state().world.map_id, 64001)
    // Leaving an unfinished fight costs nothing.
    f.call('CampaignQuit')
    assert.deepEqual([f.state().world.map_id, f.ledger().explore.used], [back, 0])

    f.ask('ExploreChallenge', { explore_id: 101 })
    f.call('MultiCampaignPlayerLoadFinish')
    f.call('WorldObjInteract', {
        objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 0 } }, interact_type: 2 }],
    })
    f.advance(361)
    f.tick()
    assert.equal(f.state().entrust.run.status, 4)
    f.call('CampaignQuit')
    assert.equal(f.ledger().explore.used, 0)

    f.ask('ExploreChallenge', { explore_id: 101 })
    f.call('MultiCampaignPlayerLoadFinish')
    f.call('WorldObjInteract', {
        objs: [{ obj: { obj_id: 3, complete: true, state_data: { step: 0 } }, interact_type: 2 }],
    })
    assert.equal(f.state().entrust.run.stage_index, 2)
    f.kill(5)
    assert.equal(f.state().entrust.run.stage_index, 3)
    const won = f.kill(6),
        [result] = f.read(won, 15988)
    assert.equal(result.is_passed, true)
    assert.deepEqual(
        result.challenge_rewards.rewards.map((row) => [row.itemid, row.itemnum]),
        [
            [319007, 40],
            [319001, 40],
        ],
    )
    assert.deepEqual(
        f.read(won, 9976).flatMap((row) => row.boxes ?? []),
        [],
    )
    assert.equal(f.sync(won).explore.used_period_count, 1)
    assert.equal(f.item(319001), 56)
    f.call('CampaignQuit')
    assert.equal(f.state().world.map_id, back)
    assert.equal(f.state().entrust.run, undefined)
    assert.equal(f.item(319001), 56)

    f.ask('ExploreChallenge', { explore_id: 101 }, ErrorCode.JiyiPavillionExploreStagePassed)
    f.ask('ExploreSweep', { explore_id: 101 })
    assert.equal(f.item(319001), 76)
    assert.deepEqual(f.sync(f.packets).round, { round_id: 2, round_step: 1 })
    f.ask('ExploreSweep', { explore_id: 101 }, ErrorCode.JiyiPavillionExploreNotYunYou)
})

test('growth, slots, guests and idle income follow the tables', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    f.grant([10, 1101, 100000])
    f.edit((s) => {
        Object.assign(s.jiyiPavillion, { level: 21, round: { id: 21, step: 2 } })
        s.jiyiPavillion.explore.entries[101] = { level: 1, passed: true, trips: 1 }
        s.jiyiPavillion.staffs[2004] = 5
        s.jiyiPavillion.slots[2] = { 2001: 2004 }
    })
    f.ask('SettleFinish')
    const round = f.sync(f.packets)
    assert.deepEqual(
        round.explore.invite.entries.map((row) => row.special_guest_id),
        [1006, 1010, 1011],
    )
    f.ask('ExploreInvite', { special_guest_id: 1006, is_correct: false })
    assert.equal(f.sync(f.packets).explore.used_period_count, 0)
    const all = f.ask('ExploreInviteAll')
    assert.deepEqual([all.success_guest_ids, all.used_period_count], [[1010, 1011], 2])

    f.ask('Activate', { entity_type: 2, entity_id: 1017 })
    f.ask('Activate', { entity_type: 2, entity_id: 1017 }, ErrorCode.JiyiPavillionDishActivateConfig)
    f.ask('Upgrade', { entity_type: 2, entity_id: 1001 })
    f.ask('SoltUpdate', { change_type: 2, slot_type: 999, slot_id: 1 }, ErrorCode.JiyiPavillionSlotLast)
    f.ask('SoltUpdate', { change_type: 1, slot_type: 999, slot_id: 2, entity_id: 1017 })
    f.ask(
        'SoltUpdate',
        { change_type: 1, slot_type: 1, slot_id: 1002, entity_id: 2004 },
        ErrorCode.JiyiPavillionSlotType,
    )
    f.ask('ExploreUpgrade', { explore_id: 101 })

    // A satisfied guest gains dish favour raised by the greeter, and its
    // server skill hands over the listed ingredients.
    const level = f.ledger().guests[1011].level,
        skill = model.guestLevels.get(1011).get(level).skill_1,
        effect = model.effects.get(Number(model.skills.get(skill).effect_id)),
        drops = [...model.drops.values()].filter((row) => row.dropId === effect.value)
    const served = (amount) => [
        f.order(1001, 7, {
            dish_level: 2,
            guest_id: 1011,
            guest_exp: 9999,
            skill_used: [
                {
                    skill_id: skill,
                    caster_type: 4,
                    caster_id: 1011,
                    effect_params: [
                        {
                            effect_id: effect.id,
                            params: drops.flatMap((row) => [row.id, row.itemId, amount ?? row.minValue]),
                        },
                    ],
                },
            ],
        }),
    ]
    f.operate(served(9999), {}, ErrorCode.JiyiPavillionAtyDate)
    const reply = f.operate(served())
    assert.equal(f.item(drops[0].itemId), drops[0].minValue)
    // Level 2 dish favour 140 plus 40 percent passes the 100 of level 1.
    assert.deepEqual(reply.upgraded_guests, [{ guest_id: 1011, level: 2, exp: 96 }])

    const money = f.money(1101),
        rate = model.levels.get(21).idle_reward
    f.ask('IdleInfo')
    f.advance(600)
    assert.deepEqual(f.ask('IdleInfo'), {
        activity_id,
        accumulated: String(rate * 10),
        rate_per_hour: String(rate * 60),
    })
    f.advance(3 * 86400)
    f.ask('IdleClaim')
    assert.equal(f.money(1101), money + model.levels.get(21).idle_limit)
    f.ask('IdleClaim', {}, ErrorCode.JiyiPavillionIdleEmpty)
})

test('lamp oil arrives by weekday and stops at the holding limit', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    assert.equal(f.money(1102), 5)
    f.advance(86400)
    f.tick()
    assert.equal(f.money(1102), 10)
    f.tick()
    assert.equal(f.money(1102), 10)
    f.advance(10 * 86400)
    f.tick()
    assert.equal(f.money(1102), 25)
})

test('10400 pavilion replay receipts survive ordinary sync and block duplicate 10405', { skip }, (t) => {
    const f = harness(t)
    f.start()
    const catalog = new ActivityCatalog(tables, {})
    const replay = {
        activity_type: 160,
        rewards: [{ reward_id: 12001101 }, { reward_id: 12001102 }, { reward_id: 99999999 }],
    }
    const packet = { replay_datas: [replay, { activity_type: 161, rewards: [{ reward_id: 12001103 }] }] }
    const result = { [activity_id]: { claims: [12001101] } }
    mergeActivityReplay(catalog, result, [packet, packet, { activitys: [{ id: activity_id }] }])
    assert.deepEqual(result[activity_id].claims, [12001101, 12001102])
    f.edit((state) => {
        state.activities[activity_id].claims = result[activity_id].claims
    })
    const card = f
        .read(f.login(), 10400)
        .flatMap((x) => x.activitys)
        .find((x) => x.id === activity_id)
    const reward = card.rewards.find((x) => x.id === 12001102)
    assert.deepEqual([reward.state, reward.val], [2, catalog.rewardById.get(reward.id).para])
    const before = f.money(1)
    const [reply] = f.read(f.call('ActivityReward', { activity_id, reward_id_list: [reward.id] }), 10405)
    assert.equal(reply.rewards.length, 0)
    assert.equal(f.money(1), before)
})

test('the activity rewards count pavilion progress', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    f.operate([])
    f.ask('Upgrade', { entity_type: 1, entity_id: 1001 })
    const sent = f.read(f.packets, protocol.byName.get('CSProtoActivitySync').id)
    const row = (id) => sent[0].activitys[0].rewards.find((reward) => reward.id === id)
    assert.deepEqual([row(12001101).state, row(12001102).state], [1, 0])
    assert.throws(() => f.call('ActivityReward', { activity_id, reward_id_list: [12001102] }))
    f.call('ActivityReward', { activity_id, reward_id_list: [12001101] })
    assert.ok(f.state().activities[activity_id].claims.includes(12001101))
})

test('lasting guest skills follow the order of dishes and carry into later rounds', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    const success = (guest) => ({ guest, way: 1, content: 1, state: 2 })
    f.edit((s) => {
        const ledger = s.jiyiPavillion
        Object.assign(ledger, { level: 22, round: { id: 25, step: 1 } })
        ledger.explore.entries[101] = { level: 1, passed: true, trips: 1 }
        ledger.dishes[1003] = 1
        ledger.slots[999] = { 1: 1003 }
        for (const id of [1005, 1008, 1024]) ledger.guests[id] = { level: 1, exp: 0 }
        ledger.explore.invite = [success(1024), success(1005), success(1008)]
    })
    f.grant([3, 319004, 100])
    const skills = (id) => model.guestLevels.get(id).get(1),
        cast = (skill_id, caster_id) => ({ skill_id, caster_type: 4, caster_id })
    const absent = skills(1005).skill_2,
        orders = [0, 1, 2, 3].map(() => f.order(1003, 42))
    orders[0].skill_used = [cast(skills(1024).skill_1, 1024)]
    const event = (event_type, order_index) => ({ event_type, order_index })
    f.operate(orders, {
        pre_skill_used: [cast(absent, 1005)],
        order_events: [
            event(0, 0),
            event(1, 0),
            event(0, 1),
            { event_type: 2, pre_skill_index: 0 },
            event(0, 2),
            event(0, 3),
        ],
    })
    // Two dishes after the first cost 30 percent less: 4 + 3 + 3 + 4.
    assert.equal(f.item(319004), 86)
    const missing = f.ledger().buffs.find((buff) => buff.owner_id === 1005)
    assert.deepEqual([missing.from, missing.until], [26, 30])
    f.ask('SettleFinish')
    assert.equal(f.sync(f.packets).round.round_id, 26)
    f.edit((s) => Object.assign(s.jiyiPavillion, { round: { id: 30, step: 2 } }))
    f.ask('SettleFinish')
    assert.equal(
        f.ledger().buffs.some((buff) => buff.owner_id === 1005),
        false,
    )

    f.edit((s) => {
        const { round, explore } = s.jiyiPavillion
        Object.assign(s.jiyiPavillion, {
            round: { ...round, step: 1 },
            explore: { ...explore, invite: [success(1005)] },
        })
    })
    f.operate([f.order(1003, 42, { skill_used: [cast(skills(1005).skill_1, 1005)] })])
    f.ask('SettleFinish')
    const [kept] = f.sync(f.packets).buffs.buff_datas
    assert.deepEqual([kept.owner_id, kept.buff_id, kept.stack], [1005, 2100511, 1])
})

test('the token shop opens with the pavilion activity in every stage', { skip }, (t) => {
    const f = harness(t),
        ids = [100201, 100202, 100203]
    f.start()
    f.tick()
    const catalog = new ShopCatalog(tables)
    assert.deepEqual(catalog.closedShopGroups(), [])
    const activity = tables.find('game_events', activity_id),
        times = new ActivityCatalog(tables, {}).commonTimes(monday).data_list,
        window = (id) => times.find((row) => row.time_id === id)
    for (const id of [60021, 60022, 60023])
        assert.deepEqual({ ...window(id), time_id: 0 }, { ...window(activity.timelimit), time_id: 0 })
    const sync = protocol.byName.get('SCProtoShopInfoSync').id,
        info = (shop_id) => f.read(f.call('ShopInfoReq', { shop_id }), sync)[0].shop_info
    assert.deepEqual(
        ids.map((id) => info(id).shop_items.length),
        [19, 17, 19],
    )

    const buy = (shop_id, slot_id, times = 1) =>
        f.call('ShopBuyItems', { shop_id, items: [{ slot_id, goods_id: catalog.slots.get(slot_id).slotParam, times }] })
    f.grant([10, 10021, 1000])
    // The hatchling items ask for one and two finished evenings.
    const locked = { code: ErrorCode.ShopItemUnlock }
    assert.throws(() => buy(100201, 1002512), locked)
    f.operate([])
    buy(100201, 1002512)
    assert.deepEqual([f.item(2200024), f.money(10021)], [1, 600])
    assert.throws(() => buy(100201, 1002513), locked)
    const oil = f.money(1102)
    buy(100203, 1002717, 2)
    assert.deepEqual([f.money(1102), f.money(10021)], [oil + 2, 598])

    // Switching the activity off in the panel closes the shop and keeps the tokens.
    const openings = new OpeningSettings(f.store.db, tables)
    openings.save('activity', activity_id, { enabled: false, starts_at: 0, ends_at: 0, revision: 1 })
    assert.throws(() => buy(100203, 1002717), { code: ErrorCode.ShopNotOpen })
    openings.save('activity', activity_id, null)
    buy(100203, 1002717)
    assert.equal(f.money(10021), 597)
})

test('claimed activity rewards also raise the total shown on the card', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    f.edit((s) => Object.assign(s.jiyiPavillion, { level: 4 }))
    f.call('ActivityReward', { activity_id, reward_id_list: [12001102, 12001103] })
    const total = () => f.state().player.attr_infos.act_attrs.find((row) => row.event_id === activity_id).attr
    assert.deepEqual([f.money(10021), Number(total().attr_val)], [1200, 1200])
    f.edit((s) => grantRewards(tables, s, [{ itemtype: 10, itemid: 10021, itemnum: 5 }]))
    assert.deepEqual([f.money(10021), Number(total().attr_val)], [1205, 1200])
})

test('pavilion achievements finish from lasting progress', { skip }, (t) => {
    const f = harness(t),
        rules = achievementCatalogue(tables).rules,
        ids = [
            4040012, 4040013, 4040014, 4040015, 4040016, 4040017, 4040018, 4040019, 4040020, 4040021, 4040022, 4040023,
        ]
    for (const id of ids) assert.equal(rules.get(id).supported, true, String(id))
    f.start()
    f.tick()
    const entry = (id) => f.state().achievements.entries[id]
    // A waiter on duty, and a day too early, do not count.
    f.edit((s) => {
        const { slots } = s.jiyiPavillion
        Object.assign(s.jiyiPavillion, {
            round: { id: 10, step: 1 },
            slots: { ...slots, 2: { 2001: 2002 } },
            staffs: { ...s.jiyiPavillion.staffs, 2002: 1 },
        })
    })
    f.operate([])
    assert.equal(entry(4040023)?.finishTime ?? 0, 0)
    f.edit((s) => {
        const { slots, staffs, dishes, operate, explore } = s.jiyiPavillion
        const all = (map, level) => Object.fromEntries([...map.keys()].map((id) => [id, level]))
        Object.assign(s.jiyiPavillion, {
            level: 40,
            round: { id: 11, step: 1 },
            slots: { ...slots, 2: {} },
            staffs: { ...staffs, ...all(model.staffs, 5) },
            dishes: { ...dishes, ...all(model.dishes, 1), 1001: 5 },
            operate: { ...operate, sales: 1000000, best: 10000 },
            explore: {
                ...explore,
                entries: Object.fromEntries(
                    [...model.explores.keys()].map((id) => [id, { level: 5, passed: true, trips: 1 }]),
                ),
            },
        })
    })
    // Guests use their stored level, one above the level on screen. Guest 1000
    // has a short ladder and cannot stand in for a missing guest.
    const favour = [4040017, 4040018, 4040020],
        full = [...model.guests.keys()].filter((id) => id !== 1000),
        done = () => favour.map((id) => entry(id)?.finishTime > 0),
        guests = (level, last) => {
            f.edit((s) => {
                const rows = full.map((id) => [id, { level, exp: 0 }])
                rows[0][1].level = last
                s.jiyiPavillion = {
                    ...s.jiyiPavillion,
                    round: { ...s.jiyiPavillion.round, step: 1 },
                    guests: Object.fromEntries([[1000, { level: 2, exp: 0 }], ...rows]),
                }
            })
            f.operate([])
            return done()
        }
    assert.equal(full.length, 24)
    assert.deepEqual(guests(2, 1), [false, false, false])
    assert.deepEqual(guests(5, 2), [false, false, true])
    assert.deepEqual(guests(5, 6), [true, false, true])
    assert.deepEqual(guests(6, 6), [true, true, true])
    for (const id of ids) assert.ok(entry(id)?.finishTime > 0, String(id))
})

test('travelogue tasks follow the pavilion level', { skip }, (t) => {
    const f = harness(t),
        batch = protocol.byName.get('SCProtoBattlePassBatchTaskSync').id
    const counts = () => {
        const rows = f
            .read(f.call('JiyiPavillionOperateState', { u32: 1 }), batch)
            .flatMap((data) => data.one_task)
            .filter((row) => [1001406, 1001407].includes(row.task_id))
        return rows.map((row) => [row.curr_count, row.state])
    }
    f.start()
    f.tick()
    counts()
    assert.deepEqual(counts(), [])
    f.edit((s) => Object.assign(s.jiyiPavillion, { level: 15 }))
    assert.deepEqual(counts(), [
        [15, 1],
        [15, 0],
    ])
    assert.deepEqual(counts(), [])
})

test('every story, tracked dish and finished event is kept', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    const last = [...model.dishes.keys()].at(-1)
    for (const dish_id of [last, 0]) {
        f.ask('DishTrack', { dish_id })
        assert.equal(f.ledger().track, dish_id)
    }
    for (const story_id of model.stories.keys()) for (let i = 0; i < 2; i++) f.ask('StoryRecord', { story_id })
    assert.deepEqual(f.ledger().stories, [...model.stories.keys()])

    f.edit((s) => s.jiyiPavillion.explore.events.push(1))
    assert.equal(f.ask('ExploreEventFinish', { event_id: 1 }).event_id, 1)
    assert.deepEqual([f.ledger().explore.events.includes(1), f.ledger().explore.done.at(-1)], [false, 1])
    f.ask('ExploreEventFinish', { event_id: 1 }, ErrorCode.JiyiPavillionExploreEventInvalid)
    f.ask('ExploreHarvestInfo')
    assert(f.sync(f.packets))
})

test('one-key harvest pays every passed place and uses both periods', { skip }, (t) => {
    const f = harness(t),
        unlocked = [...model.levels].find(([, row]) => row.unlock_sweep === 1)[0]
    f.start()
    f.tick()
    f.operate([])
    f.ask('Upgrade', { entity_type: 1, entity_id: 1001 })
    f.ask('SettleFinish')
    f.ask('ExploreHarvest', {}, ErrorCode.JiyiPavillionExploreAfkNotUnlocked)
    f.edit((s) => {
        s.jiyiPavillion.level = unlocked
        s.jiyiPavillion.explore.entries[101] = { ...s.jiyiPavillion.explore.entries[101], level: 1, passed: true }
    })
    const before = f.item(319001),
        { got_rewards } = f.ask('ExploreHarvest')
    assert(got_rewards.rewards.length)
    assert(f.item(319001) >= before)
    f.ask('ExploreHarvest', {}, ErrorCode.JiyiPavillionExploreNotYunYou)
})
