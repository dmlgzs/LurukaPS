import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { CombatLayout } from '../src/combat-layout.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { startServer } from '../src/server.js'
import { Store } from '../src/store.js'
import { encodeFrame, prepareFrame } from '../src/wire.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    start = 1797359061

// One saved account, copied for each way of logging in.
async function saved(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-login-'))
    const opened = []
    t.after(async () => {
        for (const { store } of opened) await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    t.mock.method(Date, 'now', () => start * 1000)
    const file = path.join(dir, 'seed.sqlite'),
        seed = open(file)
    seed.enter()
    await seed.store.closeAsync()
    let copies = 0
    return () => {
        const copy = path.join(dir, `copy-${++copies}.sqlite`)
        fs.copyFileSync(file, copy)
        opened.push(open(copy))
        return opened.at(-1)
    }
}
function open(file) {
    const store = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, {
            rng: (min, max) => (max === undefined ? 0 : min),
            clock: () => start,
            arenaClockMs: () => start * 1000,
            homeAutomationPolicy: config.homeAutomationPolicy,
        }),
        session = { token: '0'.repeat(48) }
    const send = (name, value, pause) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(
            session,
            { id: entry.id, seq: 1, payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0) },
            undefined,
            pause,
        )
    }
    return {
        store,
        game,
        session,
        send,
        enter(pause) {
            send('Login', { open_id: 'staged' })
            store.setOnline(session.id, true, session.token)
            return send('EnterGame', { open_id: 'staged' }, pause)
        },
        entries: () =>
            store.db
                .prepare('SELECT count(*) FROM request_log WHERE message_id=?')
                .pluck()
                .get(protocol.byName.get('CSProtoEnterGame').id),
    }
}
const wire = (packets) => packets.map((packet) => [packet.id, packet.seq, Buffer.from(packet.payload).toString('hex')])

test('a login in steps sends and stores exactly what a login at one go does', async (t) => {
    const copy = await saved(t),
        whole = copy(),
        staged = copy()
    const expected = whole.enter()
    let turns = 0
    const before = staged.entries()
    const packets = await staged.enter(async () => {
        turns++
        assert.equal(staged.session.entered, false)
        assert.equal(staged.entries(), before, 'nothing is stored before the last step')
        await nextTurn()
    })
    assert(turns > 3)
    assert.equal(staged.session.entered, true)
    assert.deepEqual(wire(packets), wire(expected))
    assert.deepEqual(staged.store.load(1), whole.store.load(1))
    assert.equal(staged.entries(), whole.entries())
    // The following request continues from the same baselines.
    assert.deepEqual(wire(await staged.send('MapLoadFinish')), wire(await whole.send('MapLoadFinish')))
})

test('a change by someone else during the steps is kept, and the player still enters once', async (t) => {
    const player = (await saved(t))()
    const before = player.entries()
    let turns = 0
    const packets = await player.enter(async () => {
        // For example a gift from a friend, stored by another request.
        if (++turns === 3) player.store.transact(1, 0, (state) => void (state.flags.gift = 4321))
        await nextTurn()
    })
    assert.equal(player.session.entered, true)
    assert.equal(player.store.load(1).state.flags.gift, 4321)
    assert.equal(player.entries(), before + 1)
    assert(packets.some((packet) => packet.id === protocol.byName.get('CSProtoEnterGame').id))
})

test('losing the connection during the steps leaves the save untouched', async (t) => {
    const player = (await saved(t))(),
        before = player.store.load(1)
    let turns = 0
    await assert.rejects(
        player.enter(async () => {
            if (++turns === 4) throw Error('connection lost')
            await nextTurn()
        }),
        /connection lost/,
    )
    assert.equal(player.session.entered, false)
    assert.deepEqual(player.store.load(1), before)
    // The account can log in again at once.
    assert((await player.enter(nextTurn)).length > 50)
})

test('an unsaved state from the last session is stored first and does not force a second pass', async (t) => {
    const player = (await saved(t))()
    player.enter()
    player.store.transact(1, 1, (state) => void state.world.pos.x++, { defer: true })
    player.store.setOnline(1, false)
    assert(player.store.pending.has(1))
    const again = player.store.load(1).state.world.pos.x
    player.session.entered = false
    player.session.openId = undefined
    const once = t.mock.method(player.store, 'transact'),
        { id } = protocol.byName.get('CSProtoEnterGame')
    await player.enter(nextTurn)
    assert.equal(once.mock.calls.filter((call) => call.arguments[1] === id).length, 0)
    assert.equal(player.store.load(1).state.world.pos.x, again)
})

test('a player who leaves with unsaved changes keeps the rows they are compared with', async (t) => {
    const player = (await saved(t))()
    player.enter()
    await player.send('MapLoadFinish')
    player.store.transact(1, 1, (state) => void state.world.pos.x++, { defer: true })
    const expected = player.store.load(1).state
    player.store.setOnline(1, false)
    const read = t.mock.method(CombatLayout.prototype, 'restore')
    await player.store.flushDeferred()
    assert.equal(read.mock.callCount(), 0)
    assert.deepEqual(player.store.load(1).state, expected)
})

test('a timer settlement borrows the committed state instead of decoding the save', async (t) => {
    const player = (await saved(t))()
    player.enter()
    await player.send('GamePause', { operate: false, game_time: '1' })
    const decoded = t.mock.method(CombatLayout.prototype, 'restore')
    t.mock.method(player.game, 'maintenancePlan', () => ({ worldCollectionReady: true, durable: true }))
    player.game.tick(1, player.session)
    assert.equal(decoded.mock.callCount(), 0)
})

test('a frame prepared in advance is byte for byte the ordinary frame', () => {
    for (const payload of [
        Buffer.alloc(10, 1),
        Buffer.alloc(5000, 'abcdef'),
        Buffer.from(Array.from({ length: 3000 }, (_, i) => (Math.imul(i, 2654435761) >>> 13) & 255)),
    ]) {
        const ordinary = encodeFrame({ id: 7, seq: 3, pushSeq: 4 }, Buffer.from(payload))
        prepareFrame(payload)
        assert.deepEqual(encodeFrame({ id: 7, seq: 3, pushSeq: 4 }, payload), ordinary)
        assert.deepEqual(encodeFrame({ id: 7, seq: 3, pushSeq: 4 }, payload), ordinary)
    }
})

test('over TCP others are answered during a login, a takeover works and so does entering directly', async () => {
    const server = await startServer({
            ...config,
            host: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database: ':memory:',
            adminEnabled: false,
        }),
        clients = []
    const connect = async () => {
        clients.push(await connectObtClient(server))
        return clients.at(-1)
    }
    try {
        const other = await connect()
        await other.login('bystander')
        const first = await connect(),
            logged = await first.call('Login', { open_id: 'player' })
        const entering = first.call('EnterGame', { open_id: 'player' }).then(
            () => 'entered',
            () => 'closed',
        )
        await nextTurn()
        const answered = other.call('Ping', { client_ts: '1' }).then(() => 'answered')
        assert.equal(await Promise.race([entering, answered]), 'answered')
        assert.equal(await entering, 'entered')

        // The same account from a second device while the first is still entering.
        const second = await connect(),
            third = await connect()
        await second.call('Login', { open_id: 'player' })
        second.send('EnterGame', { open_id: 'player' })
        assert.equal(await third.login('player'), logged.data.pid)
        assert.equal((await third.call('GamePause', { operate: false, game_time: '1' })).frame.error, 0)
        assert.equal(first.socket.destroyed || first.socket.readyState !== 'open', true)

        const direct = await connect(),
            reply = await direct.call('EnterGame', { open_id: 'direct' })
        assert.equal(reply.frame.error, 0)
        assert(reply.data.player_id > 0)
    } finally {
        for (const client of clients) await client.close()
        await server.close()
    }
})
