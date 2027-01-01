import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { doubleDropSnapshot, spendDoubleDrop } from '../src/activity-double-drop.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { achievementFixture } from './achievement-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'

const id = 40001
function prepareTables(tables) {
    tables.cache.set('game_events', [
        ...tables.get('game_events').filter((row) => row.id !== id),
        { id, systemId: id, type: 40, show: 1, condition: '2004#10' },
    ])
    tables.cache.set('game_events_double_drop', [{ id, Type: '0|1', RefreshType: 1, upTimeEach: '3|3', param: 2 }])
}
test('10400 import merges double-drop counters by category on the captured day only', (t) => {
    const now = 1800000000
    const f = achievementFixture('double-drop-import', ':memory:', { prepareTables, now })
    t.after(() => f.store.close())
    const { protocol, game, tables } = f
    const sync = (data) =>
        game.packet(10400, {
            activitys: [{ id, data: { double_drop: { data, reset_time: String(game.activities.nextDayAt(now)) } } }],
        })
    const trace = [
        ...f.entryPackets,
        sync([
            { id: 0, times: 1 },
            { id: 1, times: 2 },
        ]),
        sync([{ id: 1, times: 3 }]),
    ]
    const capture = readCapture(protocol, officialCapture(protocol, trace).join('\n'))
    const { state } = captureState({ tables, game, capture, openId: 'double-drop-copy', now: now + 86400 })
    const catalog = game.activities
    const counts = (at) =>
        doubleDropSnapshot(catalog, state.activities[id], catalog.doubleDrops.get(id), at).data.map((r) => r.times)
    assert.deepEqual(counts(now), [1, 3])
    assert.deepEqual(counts(catalog.nextDayAt(now)), [0, 0])
})

test('9974 limits independent bonus rolls to paid shares and remaining category uses', (t) => {
    const tables = new Tables(configuration().tables)
    prepareTables(tables)
    const f = materialServerFixture('double-drop-material', { tables })
    t.after(() => f.close())
    const catalog = f.game.activities
    const now = 1800000000
    const state = structuredClone(f.state())
    const c = { tables, state, now, activityCatalog: catalog, pushBefore: () => {} }
    const costs = [{ itemtype: 10, itemid: 3, itemnum: 30 }]
    const uses = () =>
        doubleDropSnapshot(catalog, state.activities?.[id], catalog.doubleDrops.get(id), c.now).data.map((r) => r.times)
    assert.equal(spendDoubleDrop(c, { kind: 'entrust' }, [], 1), 0)
    assert.equal(spendDoubleDrop(c, { kind: 'material', entrust_id: 20101 }, costs, 1), 0)
    assert.equal(spendDoubleDrop(c, { kind: 'entrust' }, costs, 1), 1)
    assert.deepEqual(uses(), [1, 0])
    c.now = catalog.nextDayAt(now)
    assert.deepEqual(uses(), [0, 0])

    f.begin(10101)
    f.win()
    f.store.transact(f.state().player.basic_info.id, 0, (s) => {
        catalog.entry(s, id).doubleDrop = { day: catalog.day(now), used: { 1: 2 } }
    })
    const before = f.stamina()
    const claim = () => f.call('StaminaBoxGet', { box_id: f.chest().id, times: 2 })
    const encode = f.protocol.encode
    f.protocol.encode = function (name, ...args) {
        if (name === f.protocol.byId.get(9974).rsp) throw Error('bonus reply failed')
        return encode.call(this, name, ...args)
    }
    try {
        assert.throws(claim, /bonus reply failed/)
    } finally {
        f.protocol.encode = encode
    }
    assert.equal(f.stamina(), before)
    assert.equal(f.state().activities[id].doubleDrop.used[1], 2)
    const frames = claim()
    const reply = f.reply('StaminaBoxGet', frames)
    const value = (section, item) => section.rewards.find((r) => r.itemtype === 10 && r.itemid === item)?.itemnum
    assert.equal(before - f.stamina(), 60)
    assert.equal(value(reply.reward, 2), 20000)
    assert.equal(value(reply.extra_reward, 2), 10000)
    assert.equal(value(reply.reward, 10), 600)
    assert.equal(value(reply.reward, 11), 300)
    assert.equal(value(reply.extra_reward, 10), undefined)
    assert.equal(value(reply.extra_reward, 11), undefined)
    const counts = (packets) =>
        f.protocol
            .decode('ActivitySync', packets.find((p) => p.id === 10400).payload)
            .activitys.find((row) => row.id === id).data.double_drop.data
    assert.deepEqual(counts(frames), [
        { id: 0, times: 0 },
        { id: 1, times: 3 },
    ])
    assert.ok(frames.findIndex((p) => p.id === 10400) < frames.findIndex((p) => p.id === 9974))
    assert.deepEqual(f.reply('StaminaBoxGet', claim()).extra_reward.rewards, [])
    assert.equal(before - f.stamina(), 60)
    assert.deepEqual(counts(f.login()), counts(frames))
})
