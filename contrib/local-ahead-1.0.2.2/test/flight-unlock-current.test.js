import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Game } from '../src/game.js'
import { Store } from '../src/store.js'
import {
    FLIGHT_DEFAULT_LEVEL,
    FLIGHT_LOCKED_LEVEL,
    ensureFlightUnlocked,
    flightUnlockLevel,
} from '../src/flight-unlock.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const sandbox = { starterProfile: { schemaVersion: 1, mode: 'sandbox', clientVersion: '1.0.2.2' } }
const normal = { starterProfile: { schemaVersion: 1, mode: 'normal', clientVersion: '1.0.2.2' } }
const fakeTables = (rows) => ({
    get: (name) => (name === 'explore_map_reward' ? rows : []),
    find: (name, id) => (name === 'world_city' && [100, 101, 200, 300].includes(id) ? { id } : undefined),
})

test('flightUnlockLevel follows the client gate: first systemUnlock 3 row, default 1, locked max', () => {
    // GetLockFlyLevel returns the first systemUnlock=3 row, not the highest one.
    const rows = [
        { mapId: 100, systemUnlock: 0, exploreLevel: 1 },
        { mapId: 100, systemUnlock: 3, exploreLevel: 4 },
        { mapId: 100, systemUnlock: 3, exploreLevel: 7 },
    ]
    assert.equal(flightUnlockLevel(fakeTables(rows), 100), 4)
    // No reward rows for the scene: DefaultFlyUnlockLevel.
    assert.equal(flightUnlockLevel(fakeTables(rows), 200), FLIGHT_DEFAULT_LEVEL)
    assert.equal(FLIGHT_DEFAULT_LEVEL, 1)
    // Rows exist but none unlocks flight by level: LockedFlyUnlockLevel.
    assert.equal(
        flightUnlockLevel(fakeTables([{ mapId: 101, systemUnlock: 5, exploreLevel: 3 }]), 101),
        FLIGHT_LOCKED_LEVEL,
    )
    assert.equal(FLIGHT_LOCKED_LEVEL, 0x7fffffff)
    // Real client tables: both reward maps gate at level 2.
    assert.equal(flightUnlockLevel(tables, 100), 2)
    assert.equal(flightUnlockLevel(tables, 101), 2)
})

test('ensureFlightUnlocked raises to the gate minimum, keeps higher progress, and is idempotent', () => {
    const state = { ...sandbox }
    assert.equal(ensureFlightUnlocked(tables, state, 10), true)
    const maps = Object.fromEntries(state.exploration.map_info.map((m) => [m.map_id, m]))
    assert.deepEqual(
        Object.keys(maps)
            .map(Number)
            .sort((a, b) => a - b),
        [100, 101],
    )
    assert.equal(maps[100].lv, 2)
    assert.equal(maps[101].lv, 2)
    assert.ok(state.exploration.map_info.every((m) => m.exp === 0 && m.rewards.length === 0 && m.time === 10))
    assert.deepEqual(state.exploration.mission_info, [])
    // Exactly at the boundary: nothing changes.
    assert.equal(ensureFlightUnlocked(tables, state, 11), false)
    // Below the boundary is raised; higher levels and saved fields are preserved.
    state.exploration.map_info.find((m) => m.map_id === 100).lv = 5
    Object.assign(
        state.exploration.map_info.find((m) => m.map_id === 100),
        { exp: 91, time: 7, rewards: [1, 2] },
    )
    state.exploration.map_info.find((m) => m.map_id === 101).lv = 1
    state.exploration.mission_info.push({ exploration_id: 12, num: 1, complete: true })
    assert.equal(ensureFlightUnlocked(tables, state, 12), true)
    assert.deepEqual(
        state.exploration.map_info.find((m) => m.map_id === 100),
        { map_id: 100, lv: 5, exp: 91, time: 7, rewards: [1, 2] },
    )
    assert.equal(state.exploration.map_info.find((m) => m.map_id === 101).lv, 2)
    assert.deepEqual(state.exploration.mission_info, [{ exploration_id: 12, num: 1, complete: true }])
})

test('ensureFlightUnlocked handles scenes without gate rows and keeps never-unlockable scenes', () => {
    // A saved scene with no reward rows uses the client default level 1.
    const defaultState = {
        ...sandbox,
        exploration: {
            map_info: [{ map_id: 200, lv: 0, exp: 0, time: 1, rewards: [] }],
            mission_info: [],
        },
    }
    assert.equal(ensureFlightUnlocked(tables, defaultState, 20), true)
    assert.equal(defaultState.exploration.map_info.find((m) => m.map_id === 200).lv, 1)
    // Rows without systemUnlock=3 never unlock by level: never raise to int.MaxValue.
    const lockedState = {
        ...sandbox,
        exploration: {
            map_info: [{ map_id: 300, lv: 2, exp: 5, time: 3, rewards: [9] }],
            mission_info: [],
        },
    }
    assert.equal(
        ensureFlightUnlocked(fakeTables([{ mapId: 300, systemUnlock: 5, exploreLevel: 6 }]), lockedState, 21),
        false,
    )
    assert.deepEqual(lockedState.exploration.map_info[0], { map_id: 300, lv: 2, exp: 5, time: 3, rewards: [9] })
    // A missing scene with no rows is not invented: no exploration curve exists.
    const empty = { ...sandbox, exploration: { map_info: [], mission_info: [] } }
    ensureFlightUnlocked(fakeTables([]), empty, 22)
    assert.deepEqual(empty.exploration.map_info, [])
})

test('normal starter profile never receives the sandbox flight unlock', () => {
    const state = { ...normal }
    assert.equal(ensureFlightUnlocked(tables, state, 30), true)
    assert.deepEqual(state.exploration.map_info, [])
    assert.equal(ensureFlightUnlocked(tables, state, 31), false)
})

test('relogin keeps the flight gate stable and syncs it to the client', () => {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { starterProfile: 'sandbox' }),
        entry = protocol.byName.get('CSProtoEnterGame'),
        sync = protocol.byName.get('CSProtoWorldExplorationSync')
    let seq = 1
    const login = (session) =>
        game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            payload: protocol.encode(entry.req, { open_id: 'flight-unlock-current' }),
        })
    const decode = (packets) => protocol.decode(sync.rsp, packets.find((p) => p.id === sync.id).payload)
    try {
        const session = {}
        const first = decode(login(session))
        assert.equal(first.login, true)
        const levels = Object.fromEntries(first.map_info.map((m) => [m.map_id, m.lv]))
        assert.ok(levels[100] >= 2 && levels[101] >= 2, levels)
        assert.ok(first.map_info.every((m) => m.rewards.length === 0))
        const saved = store.load(session.id).state.exploration
        const again = {}
        const second = decode(login(again))
        assert.equal(again.id, session.id)
        assert.equal(second.login, true)
        assert.deepEqual(Object.fromEntries(second.map_info.map((m) => [m.map_id, m.lv])), levels)
        assert.deepEqual(store.load(session.id).state.exploration, saved)
    } finally {
        store.close()
    }
})
