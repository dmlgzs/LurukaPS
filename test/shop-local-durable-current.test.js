import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { grantRewards } from '../src/rewards.js'
import { optimizeSyncPackets } from '../src/sync-delta.js'

test('v5 shop purchase retains ordinary results, durable replies and rollback with a pending position', async () => {
    const directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/shop-local-current-', import.meta.url))),
        previousLayout = process.env.LURUKAPS_TEST_LAYOUT,
        copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value))),
        wire = (packets) => packets.map((p) => ({ id: p.id, seq: p.seq, bytes: p.payload.toString('hex') }))
    let f
    try {
        process.env.LURUKAPS_TEST_LAYOUT = '5'
        f = petModelFixture('shop-local-current', directory + '/private.sqlite')
        assert.equal(f.store.layoutVersion, 5)
        f.store.setOnline(f.session.id, true, f.session.token)
        f.store.transact(f.session.id, 0, (state) => {
            grantRewards(f.tables, state, [{ itemtype: 10, itemid: 103, itemnum: 100 }])
        })
        f.call('ShopInfoReq', { shop_id: 200011 })
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                state.world.pos = { ...state.world.pos, x: state.world.pos.x + 1 }
            },
            { defer: true, local: true, managedRows: true, movementOnly: () => true },
        )
        const request = { shop_id: 200011, items: [{ slot_id: 2070101, goods_id: 2070101, times: 1 }] },
            entry = f.protocol.byName.get('CSProtoShopBuyItems'),
            frame = { id: entry.id, seq: 79000, payload: f.protocol.encode(entry.req, request) },
            before = copy(f.state()),
            disk = committedPlayer(f.store, f.session.id),
            pending = f.store.pending.get(f.session.id),
            transact = f.store.transact.bind(f.store),
            abort = Error('ordinary-shop-draft-only'),
            encode = f.protocol.encode
        assert(pending)
        let expected, expectedWire, expectedRaw, optionsSeen
        // The old ordinary decode path runs every handler/observer/codec, then
        // aborts before publication. It must be byte-for-byte identical below.
        f.store.transact = (id, message, fn, options) =>
            message === entry.id
                ? transact(
                      id,
                      message,
                      (state, context) => {
                          const raw = fn(state, context)
                          expectedRaw = wire(raw)
                          // The aborted callback has not reached Game.dispatch's
                          // normal post-commit delta stage yet. Apply the same
                          // current codec to a private sent-cache draft.
                          expectedWire = wire(optimizeSyncPackets(f.protocol, { ...f.session }, raw, entry.name))
                          expected = copy(state)
                          throw abort
                      },
                      { ...options, local: false, asyncCommit: false },
                  )
                : transact(id, message, fn, options)
        assert.throws(
            () => f.game.dispatch(f.session, frame, () => true),
            (error) => error === abort,
        )
        f.store.transact = (id, message, fn, options) => {
            if (message === entry.id) optionsSeen = options
            return transact(
                id,
                message,
                (state, context) => {
                    const raw = fn(state, context)
                    if (message === entry.id) assert.deepEqual(wire(raw), expectedRaw)
                    return raw
                },
                options,
            )
        }
        const unchanged = () => {
            assert.deepEqual(copy(f.state()), before)
            assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
            assert.strictEqual(f.store.pending.get(f.session.id), pending)
        }
        unchanged()
        f.protocol.encode = function (type, ...args) {
            if (type === entry.rsp) throw Error('shop-local-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame, () => true), /shop-local-codec/)
        } finally {
            f.protocol.encode = encode
        }
        unchanged()
        f.store.db.exec(
            "CREATE TRIGGER fail_shop_local BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'shop-local-sql'); END",
        )
        try {
            await assert.rejects(
                f.game.dispatch(f.session, frame, () => true),
                /shop-local-sql/,
            )
        } finally {
            f.store.db.exec('DROP TRIGGER fail_shop_local')
        }
        unchanged()
        const reply = f.game.dispatch(f.session, frame, () => true)
        assert.equal(optionsSeen.local, true)
        assert.notEqual(optionsSeen.asyncCommit, false, 'a purchase must not hold up other clients')
        assert.equal(typeof reply.then, 'function', 'the reply waits for the writer')
        const result = await reply
        assert.deepEqual(wire(result), expectedWire)
        assert.deepEqual(copy(f.state()), expected)
        const saved = committedPlayer(f.store, f.session.id)
        assert.equal(saved.revision, disk.revision + 1)
        assert.equal(f.store.pending.has(f.session.id), false)
        assert.deepEqual(copy(saved.persisted.player), expected.player)
        assert.deepEqual(copy(saved.persisted.shopPurchases), expected.shopPurchases)
        assert.deepEqual(copy(saved.persisted.world), expected.world)
        assert.deepEqual(copy(saved.persisted.achievements), expected.achievements)
        assert.deepEqual(copy(saved.persisted.journey), expected.journey)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(copy(f.state().shopPurchases), expected.shopPurchases)
    } finally {
        if (previousLayout === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previousLayout
        f?.store.close()
    }
})
