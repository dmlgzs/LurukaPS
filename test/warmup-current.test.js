import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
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
        await call('CSProtoEnterGame', { open_id: 'live' })
        assert.deepEqual(
            [...tables.cache.keys()].filter((name) => !ready.has(name)),
            [],
        )
    } finally {
        store.close()
    }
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
