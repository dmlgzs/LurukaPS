import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { prepareEquipmentRules } from '../src/equipment-command.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Tables } from '../src/player.js'
import { warmUp } from '../src/warmup.js'

const config = configuration(),
    protocol = new Protocol(config.base)

test('warm-up loads login tables without touching the live database', async () => {
    const tables = new Tables(config.tables),
        createGame = (store) => new Game(protocol, store, tables, {}),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = createGame(store),
        session = {},
        call = (name, value) => {
            const entry = protocol.byName.get(name)
            return game.dispatch(session, { id: entry.id, seq: 1, payload: protocol.encode(entry.req, value) })
        }
    try {
        await call('CSProtoLogin', { open_id: 'live' })
        const dump = () =>
                JSON.stringify([
                    store.db.prepare('SELECT * FROM players').all(),
                    store.db.prepare('SELECT * FROM request_log').all(),
                    store.db.prepare('SELECT * FROM accounts').all(),
                ]),
            before = dump(),
            warnings = [],
            loaded = tables.cache.size
        assert.equal(
            await warmUp({ protocol, store, createGame, logger: { warn: (text) => warnings.push(text) } }),
            true,
            warnings.join(),
        )
        assert.equal(dump(), before)
        assert.equal(store.pending.size, 0)
        assert(tables.cache.size > loaded)
        const ready = new Set(tables.cache.keys())
        for (const name of ['story', 'task_step', 'reason_itemnum_change']) assert(ready.has(name), name)
        await call('CSProtoEnterGame', { open_id: 'live' })
        assert.deepEqual(
            [...tables.cache.keys()].filter((name) => !ready.has(name)),
            [],
        )
    } finally {
        store.close()
    }
})

test('in-flight table prefetch preserves an existing synchronous index and source references', async () => {
    const tables = new Tables(config.tables)
    const pending = tables.prefetch('story')
    const row = tables.find('story', 101292)
    const rows = tables.get('story')
    await pending
    assert.equal(tables.get('story'), rows)
    assert.equal(tables.find('story', 101292), row)
    assert.equal(
        rows.find((r) => r.id === 101292),
        row,
    )
})
test('a failed rehearsal is reported and never blocks startup', async () => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        warnings = []
    try {
        const createGame = () => {
            throw Error('broken')
        }
        assert.equal(await warmUp({ protocol, store, createGame, logger: { warn: (x) => warnings.push(x) } }), false)
        assert.match(warnings[0], /broken/)
    } finally {
        store.close()
    }
})

test('the rehearsal plays a short fight and prepares the enhancement rules for the real game', async () => {
    const tables = new Tables(config.tables),
        replies = [],
        createGame = (store) => {
            const game = new Game(protocol, store, tables, {}),
                dispatch = game.dispatch
            game.dispatch = async function (session, frame, ...rest) {
                const packets = await dispatch.call(this, session, frame, ...rest)
                replies.push([protocol.byId.get(frame.id).name, packets.map((packet) => packet.id)])
                return packets
            }
            return game
        },
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, {}),
        session = {},
        warnings = []
    try {
        for (const name of ['CSProtoLogin', 'CSProtoEnterGame']) {
            const entry = protocol.byName.get(name)
            await game.dispatch(session, {
                id: entry.id,
                seq: 1,
                payload: protocol.encode(entry.req, { open_id: 'a' }),
            })
        }
        const before = JSON.stringify(store.db.prepare('SELECT * FROM players').all())
        assert.equal(
            await warmUp({ protocol, store, createGame, logger: { warn: (text) => warnings.push(text) } }),
            true,
            warnings.join(),
        )
        assert.equal(JSON.stringify(store.db.prepare('SELECT * FROM players').all()), before)
        const hits = replies.filter(([name]) => name === 'CSProtoBattleInfoReduce'),
            accepted = protocol.byName.get('SCProtoBattleInfoReduceNtf')
        assert.equal(hits.length, 3)
        for (const [, ids] of hits) assert(ids.includes(accepted.id), JSON.stringify(ids))
        const lookups = tables.cache.size
        assert.equal(prepareEquipmentRules(game), prepareEquipmentRules({ tables }))
        assert.equal(tables.cache.size, lookups)
    } finally {
        store.close()
    }
})
