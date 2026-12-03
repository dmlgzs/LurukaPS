import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

test('current11077 searches a current visible egg from deferred position without completing it or flushing SQL', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        catalog = new WorldObjectCatalog(tables),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        account = store.login('world-search-current', (id, openId) => seedPlayer(tables, id, openId)),
        session = { id: account.id },
        entry = protocol.byName.get('CSProtoWorldObjSearch'),
        target = catalog.object(100, 2100014),
        request = { search_type: 1, search_count: 1, search_range: Math.ceil(0.5) }
    let seq = 1
    const call = () =>
            game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) }),
        state = () => store.load(account.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(account.id)
    try {
        assert.equal(entry.id, 11077)
        assert.equal(target.spawner.objectType, 31)
        assert.equal(target.row.initStatus, 0)
        assert.equal(target.row.appearCond, '')
        assert.equal(target.row.disappearCond, '')
        store.transact(account.id, 0, (s) => {
            // Explicit current-map checkpoint: this test exercises the query,
            // not prerequisite story travel or wild-egg reward selection.
            s.world.map_id = 100
            s.world.pos = { ...target.pos, x: target.pos.x + 200 }
            s.worldObjects = {}
        })
        assert(!protocol.decode(entry.rsp, call()[0].payload).results.some((r) => r.obj_id === target.row.id))
        store.transact(
            account.id,
            0,
            (s) => {
                s.world.pos = { ...target.pos }
            },
            { defer: true },
        )
        const pending = store.pending.get(account.id),
            before = structuredClone(pending.state),
            saved = sql(),
            changes = store.db.prepare('SELECT total_changes() AS n').get().n,
            packets = call(),
            response = protocol.decode(entry.rsp, packets[0].payload)
        assert.equal(packets.length, 1)
        assert.equal(packets[0].id, entry.id)
        assert.equal(response.search_type, 1)
        assert.equal(response.results.length, 1)
        assert.equal(response.results[0].obj_id, target.row.id)
        assert.deepEqual(response.results[0].pos, target.pos)
        assert.strictEqual(store.pending.get(account.id), pending)
        assert.deepEqual(pending.state, before)
        assert.deepEqual(sql(), saved)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(state().worldObjects['100:' + target.row.id], undefined, 'search is not create, collect or reward')
        const encode = protocol.encode
        protocol.encode = function (type, data) {
            if (type === entry.rsp) throw Error('world-search-current-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(call, /world-search-current-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.strictEqual(store.pending.get(account.id), pending)
        assert.deepEqual(pending.state, before)
        assert.deepEqual(sql(), saved)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(protocol.decode(entry.rsp, call()[0].payload).results[0].obj_id, target.row.id)
    } finally {
        store.close()
    }
})
