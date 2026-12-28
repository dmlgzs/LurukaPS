import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { seedPlayer, Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { preparedSystemAccess } from '../src/system-access.js'
import { homeCondition } from '../src/home-grid.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
function fixture(label, legacy) {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        account = 'permanent-feature-' + label,
        session = {}
    store.login(account, (id, openId) => {
        const state = seedPlayer(tables, id, openId)
        if (legacy) delete state.starterProfile
        // The current quick-unlock prerequisite is complete; the separate
        // system34/174 source task106010 is deliberately not completed.
        ;(state.taskRecords ??= []).push({ task_id: 106015, count: 1, time: 1 })
        return state
    })
    let seq = 1
    const call = (name, value = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, value) : Buffer.alloc(0),
        })
    }
    const initial = call('EnterGame', { open_id: account })
    const decode = (packets, name) => {
        const e = protocol.byName.get(name),
            packet = packets.find((p) => p.id === e.id)
        assert(packet, name)
        return protocol.decode(e.rsp, packet.payload)
    }
    return { store, session, initial, call, decode, state: () => store.load(session.id).state }
}

test('current legacy UI-open174 can edit its wheel without re-earning176 while normal locked174 still rejects', () => {
    const legacy = fixture('social-legacy', true),
        normal = fixture('social-normal', false)
    try {
        assert.equal(preparedSystemAccess(tables, legacy.state(), 174), true)
        assert.equal(homeCondition(tables.find('system_unlock', 174).unlockCondi, legacy.state()), false)
        assert(!legacy.decode(legacy.initial, 'CSProtoEnterGame').data.basic_info.lock_system.includes(174))
        assert(legacy.decode(legacy.initial, 'SCProtoSocialEmoticonsSyncInfo').infos.some((r) => r.id === 37))
        const request = { wheel_data: [{ index: 1, id: 37 }] },
            packets = legacy.call('UpdateEmoticonsWheel', request),
            result = legacy.decode(packets, 'SCProtoSocialEmoticonsSyncInfo')
        assert.equal(result.social_wheel[0].id, 37)
        assert.equal(legacy.state().socialWheel.slots[0].id, 37)
        const before = legacy.state()
        assert.throws(
            () => legacy.call('UpdateEmoticonsWheel', { wheel_data: [{ index: 9, id: 37 }] }),
            (e) => e.code === ErrorCode.InvalidSocialWheelIndex,
        )
        assert.deepEqual(legacy.state(), before)
        assert.equal(preparedSystemAccess(tables, normal.state(), 174), false)
        assert(normal.decode(normal.initial, 'CSProtoEnterGame').data.basic_info.lock_system.includes(174))
        const locked = normal.state()
        assert.throws(
            () => normal.call('UpdateEmoticonsWheel', request),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(normal.state(), locked)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})

test('current legacy UI-open34 can use its actual quick unlock while activity conditions and normal locked34 remain enforced', () => {
    const legacy = fixture('activity-legacy', true),
        normal = fixture('activity-normal', false)
    try {
        assert.equal(preparedSystemAccess(tables, legacy.state(), 34), true)
        assert.equal(homeCondition(tables.find('system_unlock', 34).unlockCondi, legacy.state()), false)
        const activity = tables.find('game_events', 60001)
        assert.equal(activity.quickUnlock, '2007#106015')
        const packets = legacy.call('ActivityConditionOpen', { u32: activity.id }),
            synced = legacy.decode(packets, 'CSProtoActivitySync')
        assert.equal(legacy.state().activities[activity.id].quick_unlock_status, 1)
        assert(synced.activitys.some((r) => r.id === activity.id && r.quick_unlock_status === 1))
        assert(
            !synced.activitys.some((r) => r.id === 9001),
            'An independent unmet activity condition is not permanently bypassed',
        )
        assert(!synced.activitys.some((r) => r.id === 60002), 'Missing guide configuration remains unavailable')
        assert(synced.del_activitys.includes(60002))
        assert.equal(preparedSystemAccess(tables, normal.state(), 34), false)
        const before = normal.state()
        assert.throws(
            () => normal.call('ActivityConditionOpen', { u32: activity.id }),
            (e) => e.code === ErrorCode.ActivityNotOpen,
        )
        assert.deepEqual(normal.state(), before)
    } finally {
        legacy.store.close()
        normal.store.close()
    }
})
