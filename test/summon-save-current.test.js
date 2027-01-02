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

const NOW = 1800000000
async function connect(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'summon-save-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 }),
        config = configuration(),
        protocol = new Protocol(config.base),
        tables = new Tables(config.tables),
        game = new Game(protocol, store, tables, { clock: () => NOW, arenaClockMs: () => NOW * 1000, rng: () => 0 }),
        session = { token: 's'.padEnd(48, '0') }
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    let seq = 1,
        owner = true
    const send = (name, value = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(
            session,
            { id: e.id, seq: seq++, payload: e.req ? protocol.encode(e.req, value) : Buffer.alloc(0) },
            session.entered ? () => owner : undefined,
        )
    }
    await send('Login', { open_id: 'summon' })
    store.setOnline(session.id, true, session.token)
    await send('EnterGame', { open_id: 'summon' })
    await send('MapLoadFinish')
    const state = () => store.load(session.id).state,
        row = () => store.db.prepare('SELECT revision FROM players WHERE account_id=?').pluck().get(session.id),
        group = state().player.group_mgrs.find((x) => x.type === 1),
        hero = group.groups.find((x) => x.id === group.cur_group).heros[0].hero_id
    // The first notice may also settle what the login left for later.
    await send('SwitchGroupControlEnd', { uuid: hero })
    await store.flushDeferred()
    // One request: whether its reply waited for the disk, and what it wrote.
    const observe = async (name, value) => {
        const before = row(),
            reply = send(name, value),
            waited = typeof reply?.then === 'function',
            packets = await reply
        return { waited, writes: row() - before, packets }
    }
    let index = 100
    const create = () => {
        const battle_index = String(++index)
        return observe('CreateSummon', {
            unit_id: hero,
            summon_info: { summon_type: 2, config_id: 480056, lv: 40 },
            verify_info: { battle_index, source_type: 1 },
            op_time: String(NOW * 1000),
        }).then((result) => {
            const e = protocol.byName.get('SCProtoCreateSummon'),
                packet = result.packets.find((p) => p.id === e.id)
            return { ...result, ...protocol.decode(e.rsp, packet.payload), battle_index }
        })
    }
    const edit = (change) => store.transact(session.id, 0, change)
    return { store, state, row, hero, send, observe, create, edit, session, lose: () => (owner = false) }
}
const instant = ({ waited, writes }) => assert.deepEqual({ waited, writes }, { waited: false, writes: 0 })
const durable = ({ waited, writes }) => assert.deepEqual({ waited, writes }, { waited: true, writes: 1 })

test('a summon, its removal and a finished control switch reply at once and reach the disk with the timed save', async (t) => {
    const f = await connect(t),
        sequence = BigInt(f.state().nextSummonSequence ?? '0'),
        kept = await f.create(),
        removed = await f.create()
    instant(kept)
    instant(removed)
    assert.notEqual(kept.unit_id, removed.unit_id)
    instant(await f.observe('RemoveSummon', { unit_id: removed.unit_id, op_time: String(NOW * 1000) }))
    f.edit((s) => {
        delete s.world.control_ready
    })
    instant(await f.observe('SwitchGroupControlEnd', { uuid: f.hero }))
    // Nothing new to store, so nothing to wait for either.
    instant(await f.observe('SwitchGroupControlEnd', { uuid: f.hero }))
    const check = () => {
        const s = f.state()
        assert.equal(s.nextSummonSequence, String(sequence + 2n))
        assert.deepEqual(Object.keys(s.combat.summons), [kept.unit_id])
        assert.equal(s.combat.summonRequests[removed.battle_index].removed, true)
        assert.equal(s.world.control_ready, f.hero)
    }
    check()
    const before = f.row()
    await f.store.flushDeferred()
    assert.equal(f.row(), before + 1)
    assert.equal(f.store.pending.size, 0)
    check()
})

test('a summon joins damage that waits for the timed save and keeps untouched data', async (t) => {
    const f = await connect(t)
    f.store.transact(
        f.session.id,
        0,
        (s) => {
            s.combat.damageMarker = 7
        },
        { defer: true },
    )
    const base = f.store.pending.get(f.session.id).state
    instant(await f.create())
    const next = f.store.pending.get(f.session.id).state
    assert.notEqual(next, base)
    assert.equal(next.combat.damageMarker, 7)
    for (const key of ['tasks', 'worldObjects', 'mail', 'battlePass']) assert(base[key] && next[key] === base[key], key)
    await f.store.flushDeferred()
    assert.equal(f.state().combat.damageMarker, 7)
})

test('a summon still waits for the disk in a duel, in a shared run and beside any other change', async (t) => {
    const f = await connect(t)
    const cases = {
        duel: [(s) => (s.combat.npcDuel = { map_id: 0 }), summonOnly],
        shared: [(s) => (s.sharedTeamRun = { run_id: '1' }), summonOnly],
        'other player data': [() => {}, (s) => (summonOnly(s), (s.world.angle = 5))],
        'other combat data': [() => {}, (s) => (summonOnly(s), (s.combat.damageMarker = 1))],
    }
    function summonOnly(s) {
        s.combat.summons = { ...s.combat.summons, 9: { unit_id: '9' } }
    }
    const allowed = (s) =>
        !s.sharedTeamRun && !s.combat.npcDuel && ((name, branch) => branch === 'combat' && name === 'summons')
    const run = (change, options) =>
        f.store.transact(f.session.id, 11101, (s) => (change(s), 'done'), {
            managedRows: true,
            local: true,
            commitOwner: () => true,
            ...options,
        })
    const saved = structuredClone(f.state())
    for (const [name, [prepare, change]] of Object.entries(cases)) {
        f.edit((s) => void prepare(s))
        const before = f.row(),
            reply = run(change, { timedSave: allowed })
        // A shared run is written on this thread before the call returns.
        assert.equal(typeof reply?.then === 'function', name !== 'shared', name)
        await reply
        assert.equal(f.row(), before + 1, name)
        assert.equal(f.store.pending.size, 0, name)
        f.edit((s) => {
            for (const key of Object.keys(s)) if (!Object.hasOwn(saved, key)) delete s[key]
            Object.assign(s, structuredClone(saved))
        })
    }
    assert.equal(run(summonOnly, { timedSave: allowed }), 'done')
    // Without the caller's leave the same change is written at once.
    await f.store.flushDeferred()
    const reply = run((s) => (s.combat.summons = {}))
    assert.equal(typeof reply?.then, 'function')
    await reply
})

test('the real duel rule keeps its summons durable', async (t) => {
    const f = await connect(t)
    f.edit((s) => {
        s.combat.npcDuel = { map_id: 0 }
    })
    durable(await f.create())
})

test('a replaced connection publishes no summon', async (t) => {
    const f = await connect(t),
        summons = Object.keys(f.state().combat.summons ?? {}).length
    f.lose()
    await assert.rejects(async () => f.create(), { code: ErrorCode.PlayerNotOnline })
    assert.equal(Object.keys(f.state().combat.summons ?? {}).length, summons)
    assert.equal(f.store.pending.size, 0)
})

test('a scene pause and the weather reply at once and survive a restart through the timed save', async (t) => {
    const f = await connect(t),
        pause = (operate, game_time) => f.observe('GamePause', { operate, game_time: String(NOW * 1000 + game_time) })
    // The first pause of a scene also opens its clock.
    await pause(true, 1)
    await pause(false, 2)
    await f.store.flushDeferred()
    instant(await pause(true, 3))
    instant(await f.observe('DayWeatherSync', { weather: 2 }))
    const expected = f.state().world
    assert.deepEqual([expected.pause.operate, expected.weather], [true, 2])
    const before = f.row()
    await f.store.flushDeferred()
    assert.equal(f.row(), before + 1)
    const saved = new Store(f.store.db.name, { layoutVersion: 5, readonly: true })
    try {
        assert.deepEqual(saved.load(f.session.id).state.world, expected)
    } finally {
        saved.close()
    }
})

test('a pause or weather report still waits for the disk in a duel', async (t) => {
    const f = await connect(t)
    f.edit((s) => (s.combat.npcDuel = { map_id: 0 }))
    const time = (n) => String(NOW * 1000 + n)
    await f.observe('GamePause', { operate: true, game_time: time(1) })
    durable(await f.observe('GamePause', { operate: false, game_time: time(2) }))
    durable(await f.observe('DayWeatherSync', { weather: 2 }))
})
