import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { journeySnapshot, observeJourney, journeyModel, journeyPoints } from '../src/journey.js'
import { recordHomeSaleIncome } from '../src/home-sale-income-progress.js'
import { homeExchangeCurrency } from '../src/home-exchange-currency.js'
import { selectionDefinition, trustedClaimedPoints } from './journey-special-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

function imported(f, frames) {
    const { protocol, tables, game } = f
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    return captureState({ tables, game, capture, openId: 'imported-journey', now: game.clock() }).state
}

test('11880 import keeps a proved GetTask card claimable after its quest leaves the active list', (t) => {
    const f = petModelFixture('journey-captured-finished')
    t.after(() => f.store.close())
    const { game, tables, protocol } = f
    const frames = f.entryPackets.filter((p) => p.id !== 11880)
    frames.push(
        game.packet(11880, {
            journey_task: [
                { task_id: 20000, task_is_unlock: true, task_reward_status: 2 },
                {
                    task_id: 40006,
                    task_is_unlock: true,
                    task_progress: [
                        { condition_id: 2007, condition_val: 1 },
                        { condition_id: 2008, condition_val: 0 },
                    ],
                },
                {
                    task_id: 40007,
                    task_is_unlock: false,
                    task_progress: [
                        { condition_id: 2007, condition_val: 1 },
                        { condition_id: 2008, condition_val: 0 },
                    ],
                },
            ],
        }),
        game.packet(11880, {
            journey_target: [5040006, 5040007].map((target_id) => ({
                target_id,
                target_reward_status: 1,
                target_progress: [{ condition_id: 2007, condition_val: 1 }],
            })),
        }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const task = capture.login.find((r) => r.name === 'CSProtoTaskSync').data
    task.tasks = []
    const load = (ids) => {
        task.task_records = ids.map((task_id) => ({ task_id, count: 1, time: game.clock() - 100 }))
        return captureState({ game, tables, capture, openId: 'imported-quest', now: game.clock() }).state
    }
    const visible = (s) =>
        journeySnapshot(tables, s, game.clock(), undefined, { entry: true }).journey_target.some(
            (r) => r.target_id === 5040006,
        )
    assert.equal(visible(load([106023])), false, 'missing quest receipt')
    assert.equal(visible(load([323001])), false, 'other current gates still apply')
    const saved = load([106023, 323001, 102025, 600003])
    assert.ok(visible(saved))
    assert.equal(saved.journey.tasks[40007]?.unlock_receipt, undefined)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = saved.taskRecords
        s.journey = saved.journey
    })
    const claim = (id) => f.call('JourneyTaskFinish', { u32s: [id] })
    assert.throws(() => claim(40007), { code: ErrorCode.JourneyTypeLock })
    const rewards = () =>
        protocol.decode(protocol.byId.get(9869).rsp, claim(40006).find((p) => p.id === 9869).payload).rewards
    const gold = f.state().player.basic_info.gold
    assert.equal(rewards().length, 2)
    assert.deepEqual(rewards(), [])
    assert.equal(f.state().player.basic_info.gold, gold + 1000)
    assert.ok(f.state().journey.targets[5040006].claimed)
})

test('11883 imported choice follows the point receipt, retains the exact owned instance and cannot pay twice', (t) => {
    const f = petModelFixture('journey-soul-import')
    t.after(() => f.store.close())
    const { tables, game, protocol } = f
    const { choices, bit } = selectionDefinition(tables)
    const [first, other] = choices
    trustedClaimedPoints({ tables, state: f.state, edit: (fn) => f.store.transact(f.session.id, 0, fn) }, 300)
    const choose = (item) => f.call('JourneyReceiveSpecialReward', { u32s: [item.itemid, item.itemtype] })
    const chosen = choose(first)
    const [reward] = protocol.decode(protocol.byId.get(11883).rsp, chosen.find((p) => p.id === 11883).payload).rewards
    const current = structuredClone(f.state())
    const login = f.call('EnterGame', { open_id: f.name }, {})
    const frames = login.filter((p) => p.id !== 11880)
    const snapshot = journeySnapshot(tables, current, game.clock())
    const entry = game.packet(11880, { ...snapshot, special_item: undefined, reward_index: 0 })
    const partial = game.packet(11880, { reward_index: bit, special_item: reward })
    const restored = imported(f, [
        ...frames,
        entry,
        partial,
        game.packet(11880, { trace_id: 0, special_item: { itemid: 0 } }),
    ])
    assert.equal(restored.journey.pointMask, bit)
    assert.equal(restored.journey.specialItem.itemid, first.itemid)
    assert.equal(restored.journey.specialItem.guid, reward.guid)
    assert.equal(restored.player.soulessence_infos.soulessences.filter((s) => String(s.guid) === reward.guid).length, 1)
    f.store.transact(f.session.id, 0, (s) => {
        s.journey = restored.journey
    })
    const relog = f.call('EnterGame', { open_id: f.name }, {})
    const wire = protocol.decode(protocol.byId.get(11880).rsp, relog.find((p) => p.id === 11880).payload)
    assert.equal(wire.reward_index, bit)
    assert.equal(wire.special_item.itemid, first.itemid)
    assert.equal(wire.special_item.guid, reward.guid)
    const before = structuredClone(f.state().player.soulessence_infos)
    const repeated = choose(first)
    assert.deepEqual(
        protocol.decode(protocol.byId.get(11883).rsp, repeated.find((p) => p.id === 11883).payload).rewards,
        [],
    )
    assert.throws(() => choose(other), { code: ErrorCode.JourneyNoReward })
    assert.deepEqual(f.state().player.soulessence_infos, before)
    const unproven = imported(f, [...frames, entry, game.packet(11880, { special_item: reward })])
    assert.equal(unproven.journey.pointMask, 0)
    assert.equal(unproven.journey.specialItem, undefined)
})
test('11880 retains verified sale progress once across milestones and keeps earned display counts separate from points', (t) => {
    const f = petModelFixture('journey-import-sales')
    t.after(() => f.store.close())
    const { game, tables } = f,
        now = game.clock()
    const target = (target_id, condition_id, condition_val, target_reward_status = 0) => ({
        target_id,
        target_progress: [{ condition_id, condition_val }],
        target_reward_status,
    })
    const frames = f.entryPackets.filter((p) => p.id !== 11880)
    frames.push(
        game.packet(11880, {
            reward_index: 1,
            journey_target: [target(2030505, 16074, 1440), target(4060013, 12040, 4, 2)],
        }),
        game.packet(11880, {
            reward_index: 3,
            journey_target: [target(2030506, 16074, 1440), target(4060013, 12040, 0), target(4060003, 12046, 12, 2)],
        }),
        game.packet(11880, { reward_index: 0, journey_target: [target(2030505, 12046, 9999)] }),
    )
    const s = imported(f, frames)
    const recompute = () => observeJourney(tables, s, undefined, now)
    recompute()
    assert.equal(s.journey.pointMask, 3)
    assert.equal(s.journey.targets[2030505].value, 1440)
    assert.equal(s.journey.targets[2030506].value, 1440)
    assert.equal(s.journey.targets[4060013].value, 1)
    assert.equal(s.journey.targets[4060003].value, 10)
    const wire = journeySnapshot(tables, s, now)
    const shown = (id) => wire.journey_target.find((r) => r.target_id === id).target_progress[0].condition_val
    assert.deepEqual([shown(4060013), shown(4060003)], [4, 12])
    const points = journeyPoints(journeyModel(tables), s)
    assert.equal(points, 4)
    assert(!s.homeExchange?.saleIncome)
    const currency = homeExchangeCurrency(tables).resourceID
    const wallet = structuredClone(s.player.attr_infos)
    s.homeExchange ??= {}
    recordHomeSaleIncome(s, currency, [{ itemtype: 10, itemid: currency, itemnum: 8560 }])
    recompute()
    recompute()
    assert(s.journey.targets[2030505].complete)
    assert(!s.journey.targets[2030505].claimed)
    assert.equal(s.journey.targets[2030506].value, 10000)
    assert.equal(s.homeExchange.saleIncome.total, '8560')
    assert.deepEqual(s.player.attr_infos, wallet)
    assert.equal(journeyPoints(journeyModel(tables), s), points)
})
