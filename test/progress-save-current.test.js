import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { Game } from '../src/game.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'

const seed = () => ({
    player: { basic_info: { id: 1, gold: 5 }, heros_info: { heros: [], battle_infos: [] } },
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {}, combo: { active: true } },
    achievements: {
        lastAwardPoint: 0,
        entries: {
            10: { value: 1, finishTime: 0, claimed: false },
            11: { value: 9, finishTime: 1700000000, claimed: false },
        },
    },
})
function open(t, state = seed) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'progress-save-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    if (state) {
        store.login('progress', state)
        store.setOnline(1, true, 'first')
    }
    return store
}
const edit = (store, change, options = {}) =>
        store.transact(1, 9193, (state) => (change(state), 'done'), {
            managedRows: true,
            local: true,
            commitOwner: () => true,
            ...options,
        }),
    row = (store, id = 1) => store.db.prepare('SELECT revision FROM players WHERE account_id=?').pluck().get(id),
    logs = (store) => store.db.prepare('SELECT count(*) FROM request_log').pluck().get(),
    entry = (state, id, value) =>
        (state.achievements = {
            ...state.achievements,
            entries: { ...state.achievements.entries, [id]: { ...state.achievements.entries[id], ...value } },
        })

test('a running total replies at once and is stored by the timed save', async (t) => {
    const store = open(t),
        before = row(store),
        logged = logs(store)
    assert.equal(
        edit(store, (s) => entry(s, 10, { value: 2 })),
        'done',
    )
    assert.equal(
        edit(store, (s) => (s.combat.combo = { active: false, count: 3 })),
        'done',
    )
    assert.equal(store.activeFlush, undefined)
    assert.equal(row(store), before)
    const live = store.load(1).state
    assert.equal(live.achievements.entries[10].value, 2)
    assert.deepEqual(live.combat.combo, { active: false, count: 3 })
    await store.flushDeferred()
    assert.equal(row(store), before + 1)
    assert.equal(logs(store), logged + 2, 'both requests keep their log entry')
    assert.equal(store.pending.size, 0)
    assert.equal(store.load(1).state.achievements.entries[10].value, 2)
})

test('anything beyond a running total still waits for the disk and takes the total along', async (t) => {
    const changes = {
        finished: (s) => entry(s, 10, { value: 2, finishTime: 1800000000 }),
        claimed: (s) => entry(s, 11, { claimed: true }),
        'finished total': (s) => entry(s, 11, { value: 10 }),
        'award point': (s) => (s.achievements = { ...s.achievements, lastAwardPoint: 5 }),
        'new entry': (s) =>
            (s.achievements = {
                ...s.achievements,
                entries: { ...s.achievements.entries, 12: { value: 1, finishTime: 0, claimed: false } },
            }),
        'removed entry': (s) => (s.achievements = { ...s.achievements, entries: { 11: s.achievements.entries[11] } }),
        currency: (s) => {
            entry(s, 10, { value: 4 })
            s.player.basic_info.gold = 6
        },
        'other combat data': (s) => {
            s.combat.combo = { active: false }
            s.combat.entities[1] = { hp: 1 }
        },
    }
    for (const [name, change] of Object.entries(changes)) {
        const store = open(t),
            before = row(store)
        edit(store, (s) => entry(s, 10, { value: 3 }))
        assert.equal(row(store), before)
        const reply = edit(store, change)
        assert.equal(typeof reply?.then, 'function', name)
        assert.equal(await reply, 'done')
        assert.equal(row(store), before + 1, name)
        assert.equal(store.pending.size, 0, name)
        const saved = store.load(1).state.achievements.entries[10]
        if (name !== 'removed entry') assert(saved.value >= 2, name)
    }
})

test('a replaced connection publishes no total', (t) => {
    const store = open(t)
    assert.throws(() => edit(store, (s) => entry(s, 10, { value: 2 }), { commitOwner: () => false }), {
        code: ErrorCode.PlayerNotOnline,
    })
    assert.equal(store.pending.size, 0)
    assert.equal(store.load(1).state.achievements.entries[10].value, 1)
})

test('the end of a combo does not hold up the player, a better combo record does', async (t) => {
    const config = configuration(),
        store = open(t, null),
        protocol = new Protocol(config.base),
        game = new Game(protocol, store, new Tables(config.tables), { clock: () => 1800000000, rng: () => 0 }),
        session = { token: 'c'.padEnd(48, '0') }
    let seq = 1
    const send = (name, value = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(
            session,
            { id: e.id, seq: seq++, payload: e.req ? protocol.encode(e.req, value) : Buffer.alloc(0) },
            session.entered ? () => true : undefined,
        )
    }
    await send('Login', { open_id: 'combo' })
    store.setOnline(session.id, true, session.token)
    await send('EnterGame', { open_id: 'combo' })
    await send('MapLoadFinish')
    const combo = async (count) => {
        await send('ComboStart')
        const before = row(store, session.id),
            reply = send('ComboEnd', { combo_num: count, combo_damage: String(count) }),
            waits = typeof reply?.then === 'function'
        await reply
        assert.equal(store.load(session.id).state.combat.combo.count, count)
        return [waits, row(store, session.id) - before]
    }
    await combo(5)
    const record = structuredClone(store.load(session.id).state.comboProgress)
    assert.deepEqual(await combo(3), [false, 0])
    assert.deepEqual(store.load(session.id).state.comboProgress, record)
    assert(record)
    assert.deepEqual(await combo(8), [true, 1])
})
