import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { GrowupSystem } from '../src/growup.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables)

function fixture(id = 60002) {
    const system = new GrowupSystem(tables),
        entry = {},
        g = system.ensure(entry, id)
    g.cur_starting_id = 1
    g.cur_stage = 1
    g.cur_growup_stage = 1
    return {
        system,
        entry,
        g,
        apply: (effectId, randomInt = () => 0) =>
            system.effects(g, id, String(effectId), randomInt, 0, entry),
    }
}

test('effect 32/33 move real money and fill both condition ledgers', () => {
    const f = fixture()
    f.apply(22601) // 400#2
    assert.equal(f.entry.growupRuntime.money, 400)
    assert.deepEqual(f.g.cond_accum_data.event_money, [{ key: 2, value: 400 }])
    assert.deepEqual(f.g.cond_round_data.event_money, [{ key: 2, value: 400 }])
    assert.throws(
        () => f.apply(22501), // 500#0
        (e) => e.code === ErrorCode.ActivityGrowUpCondLimit,
    )
    f.apply(22601)
    f.apply(22501)
    assert.equal(f.entry.growupRuntime.money, 300)
    assert.deepEqual(f.g.cond_round_data.spend_money, [{ key1: 0, key2: 0, value: 500 }])
})

test('conditions 80025/80027 read the exact ledgers the effects write', () => {
    const f = fixture()
    f.apply(22601)
    f.apply(22601)
    f.apply(22501) // spend 500 of 800
    assert.equal(f.system.condition('80025#60002#0#0#500', f.g), true)
    assert.equal(f.system.condition('80025#60002#0#0#501', f.g), false)
    assert.equal(f.system.condition('80025#60002#1#0#1', f.g), false)
    f.apply(22801) // 3#1#1
    f.apply(22801)
    assert.deepEqual(f.g.rand_info, [{ id: 3, value: 2 }])
    assert.equal(f.system.condition('80027#60002#3#2#2', f.g), true)
    assert.equal(f.system.condition('80027#60002#3#3#5', f.g), false)
})

test('shop unlock and buy-limit effects persist typed state', () => {
    const f = fixture()
    f.apply(23115) // 39: shop good 2
    f.apply(23115)
    assert.deepEqual(f.entry.growupRuntime.shop.effect_enable_ids, [2])
    f.apply(22711) // 47: goodstype 2 +1
    f.apply(22711)
    assert.deepEqual(f.entry.growupRuntime.shop.limit_byall, [{ id: 2, value: 2 }])
    f.apply(22713) // 48: goodstype 3 +1
    assert.deepEqual(f.entry.growupRuntime.shop.limit_byday, [{ id: 3, value: 1 }])
})

test('refresh event 41 offers the named event once', () => {
    const f = fixture()
    f.apply(23101) // event 4001
    assert.deepEqual(f.g.event_datas.map((x) => x.event_id), [4001])
    assert.equal(f.g.event_datas[0].cur_step, f.system.eventSteps(4001)[0].step)
    f.apply(23101)
    assert.equal(f.g.event_datas.length, 1)
})

test('random effect 50 applies a weighted nested effect', () => {
    const f = fixture()
    f.apply(22601)
    f.apply(22601) // money 800
    f.apply(23008, () => 0) // 22502#1 first positive weight -> 600#0 spend
    assert.equal(f.entry.growupRuntime.money, 200)
    assert.deepEqual(f.g.cond_round_data.spend_money, [{ key1: 0, key2: 0, value: 600 }])
})

test('stamina cap effect 53 raises the cap and clamps the current value', () => {
    const f = fixture()
    const before = f.g.growup_stamina.max_stamina
    f.apply(22715) // 30
    assert.equal(f.g.growup_stamina.max_stamina, before + 30)
    assert(f.g.growup_stamina.stamina <= f.g.growup_stamina.max_stamina)
})

test('unreferenced effect types still hit the explicit closed guard', () => {
    const f = fixture()
    const row = tables.get('game_events_cul_effect').find((x) => x.type === 57)
    assert(row)
    assert.throws(
        () => f.apply(row.Id),
        (e) => e.code === ErrorCode.FunctionClosed,
    )
})
