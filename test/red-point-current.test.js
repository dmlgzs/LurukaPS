import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

test('current9601 publishes additive9600 insert/delete and restores retained UI flags on cold login', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-point-current-')),
        file = path.join(dir, 'private.sqlite'),
        account = 'red-point-current',
        cache = new Set(['7:1'])
    let store,
        game,
        session = {},
        seq = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => 1800000000 })
        },
        call = (name, data = {}, who = session) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(who, { id: e.id, seq: seq++, payload: protocol.encode(e.req, data) })
        },
        state = () => store.load(session.id).state,
        disk = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        consume = (packets) => {
            for (const packet of packets)
                if (packet.id === 9600) {
                    const info = protocol.decode(protocol.byId.get(9600).rsp, packet.payload).infos
                    for (const row of info.redpoints) for (const sub of row.sub_id) cache.add(`${row.id}:${sub}`)
                    for (const row of info.dredpoints) for (const sub of row.sub_id) cache.delete(`${row.id}:${sub}`)
                }
        }
    try {
        build()
        call('EnterGame', { open_id: account })
        assert(tables.get('area').some((row) => row.areaId === 1) && tables.get('area').some((row) => row.areaId === 2))
        store.transact(session.id, 0, (s) => {
            // Trusted old9601 persistence, not manufactured gameplay rewards.
            s.flags = { ...s.flags, 'red:3:2': true, 'red:7:1': false, 'red:0:0': true, unrelated_round410: true }
        })
        const replay = call('EnterGame', { open_id: account }, {})
        assert(replay.some((p) => p.id === 9600))
        consume(replay)
        assert(cache.has('3:2'))
        assert(!cache.has('7:1'))
        assert.equal(state().flags['red:0:0'], true, 'unclassifiable legacy UI key is retained, not rewritten')
        const before = state(),
            sql = disk(),
            encode = protocol.encode,
            sync = protocol.byId.get(9600),
            syncCache = session.syncCache,
            syncCacheImage = structuredClone(syncCache)
        protocol.encode = function (type, data) {
            if (type === sync.rsp) throw Error('red-point-current-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(() => call('RedPointSet', { id: 3, sub_id: 1, flag: true }), /red-point-current-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(session.syncCache, syncCache)
        assert.deepEqual(session.syncCache, syncCacheImage)
        const packets = call('RedPointSet', { id: 3, sub_id: 1, flag: true }),
            index = packets.findIndex((p) => p.id === 9600),
            ack = packets.findIndex((p) => p.id === 9601)
        assert(index >= 0 && index < ack)
        consume(packets)
        assert(cache.has('3:1'))
        assert(cache.has('3:2'))
        const cleared = call('RedPointSet', { id: 3, sub_id: 1 })
        consume(cleared)
        assert(!cache.has('3:1'))
        assert(cache.has('3:2'))
        assert.equal(state().flags['red:3:1'], false, 'omitted optional flag uses the native false default')
        consume(call('RedPointSet', { id: 3, sub_id: 1, flag: false }))
        assert(!cache.has('3:1'))
        const chosen = state(),
            chosenSql = disk()
        assert.throws(() => call('RedPointSet', { id: 0, sub_id: 1, flag: true }), { code: ErrorCode.InvalidArgument })
        assert.deepEqual(state(), chosen)
        assert.deepEqual(disk(), chosenSql)
        assert.equal(state().flags.unrelated_round410, true)
        assert.deepEqual(state().world, before.world)
        assert.deepEqual(state().player, before.player)
        store.close()
        store = null
        session = {}
        build()
        cache.add('3:1')
        cache.add('7:1')
        consume(call('EnterGame', { open_id: account }))
        assert(!cache.has('3:1'))
        assert(!cache.has('7:1'))
        assert(cache.has('3:2'))
        assert.equal(JSON.parse(disk().state).flags['red:3:1'], false)
        assert.equal(state().flags.unrelated_round410, true)
    } finally {
        store?.close()
        assert(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
