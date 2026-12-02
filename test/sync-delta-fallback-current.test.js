import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables, bytes } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'

const cfg = configuration(),
    protocol = new Protocol(cfg.base),
    tables = new Tables(cfg.tables)
test('actual ChangeSign keeps the committed raw response on post-transaction delta failure, resets sent cache and preserves Store rollback', () => {
    const store = new Store(':memory:', { flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, {
            clock: () => 1800000000,
            productionWorkPolicy: cfg.productionWorkPolicy,
        }),
        session = {}
    const encode = protocol.encode.bind(protocol),
        dispatchRaw = game.dispatchRaw.bind(game),
        sync = protocol.byName.get('CSProtoSyncPlayerData')
    let seq = 1,
        observe = false,
        phase = '',
        fault = '',
        lastRaw = null,
        injected = 0
    const warnings = [],
        originalWarn = console.warn
    console.warn = (...args) => {
        if (String(args[0]).startsWith('[sync-delta]')) warnings.push(args)
        else originalWarn(...args)
    }
    protocol.encode = (name, value) => {
        if (observe && name === sync.rsp && phase === fault) {
            fault = ''
            injected++
            throw Error('TEST_PAYLOAD_MUST_NOT_LEAK')
        }
        return encode(name, value)
    }
    game.dispatchRaw = (s, frame) => {
        phase = 'raw'
        const result = dispatchRaw(s, frame)
        if (observe) {
            lastRaw = result
            phase = 'delta'
        }
        return result
    }
    const call = (name, data) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, {
            id: entry.id,
            seq: seq++,
            pushSeq: 17,
            payload: protocol.encode(entry.req, data),
        })
    }
    const database = () => store.db.prepare('select state,revision from players where account_id=?').get(session.id)
    const signatures = (packets) =>
        packets
            .filter((p) => p.id === sync.id)
            .map((p) => protocol.decode(sync.rsp, p.payload).basic_info?.sign)
            .filter(Boolean)
    try {
        call('EnterGame', { open_id: 'private-sync-delta-fallback' })
        const oldSign = bytes('DeltaBefore'),
            newSign = bytes('DeltaAfter')
        call('ChangeSign', { sign: oldSign })
        const before = database(),
            oldCache = session.syncCache,
            oldImage = structuredClone(oldCache),
            oldBuckets = new Map(oldCache)
        assert(oldCache.get('player.basic').has('sign'))
        observe = true
        fault = 'delta'
        const output = call('ChangeSign', { sign: newSign })
        assert.equal(injected, 1)
        assert.strictEqual(output, lastRaw, 'fallback must retain the original packet array/order/metadata/buffers')
        assert(output.length > 1)
        assert(output.every((packet) => !packet.error))
        for (const packet of output) protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
        const committed = database()
        assert.equal(committed.revision, before.revision + 1)
        assert.equal(JSON.parse(committed.state).player.basic_info.sign, newSign)
        assert(signatures(output).includes(newSign))
        assert.deepEqual(oldCache, oldImage, 'failed delta may not change a borrowed cache bucket')
        for (const [key, bucket] of oldBuckets) assert.strictEqual(oldCache.get(key), bucket)
        assert.notStrictEqual(session.syncCache, oldCache)
        assert.equal(session.syncCache.size, 0, 'raw fallback invalidates stale SENT signatures')
        assert.equal(warnings.length, 1)
        assert.equal(warnings[0][1].request, 'CSProtoChangeSign')
        assert.equal(warnings[0][1].errorKind, 'Error')
        assert(!JSON.stringify(warnings).includes('TEST_PAYLOAD_MUST_NOT_LEAK'))
        assert(!JSON.stringify(warnings).includes(newSign))
        const restored = call('ChangeSign', { sign: oldSign })
        assert(signatures(restored).includes(oldSign), 'return to the old cached value must still reach the receiver')
        assert.equal(
            call('ChangeSign', { sign: oldSign }).some((p) => p.id === sync.id),
            false,
            'normal delta suppression resumes after rebuilding',
        )
        const stable = database(),
            stableCache = session.syncCache,
            stableImage = structuredClone(stableCache)
        fault = 'raw'
        assert.throws(() => call('ChangeSign', { sign: bytes('NeverCommitted') }), /TEST_PAYLOAD_MUST_NOT_LEAK/)
        assert.equal(injected, 2)
        assert.deepEqual(database(), stable, 'original Store encoding failure must still roll back the draft')
        assert.strictEqual(session.syncCache, stableCache)
        assert.deepEqual(session.syncCache, stableImage)
        assert.equal(warnings.length, 1, 'the optimizer must not swallow or relabel original encoding errors')
    } finally {
        protocol.encode = encode
        game.dispatchRaw = dispatchRaw
        console.warn = originalWarn
        store.close()
    }
})
