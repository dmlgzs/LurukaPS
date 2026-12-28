import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('activity quick-unlock local draft preserves full observer state and wire output with synchronous durability and codec rollback', () => {
    const realNow = Date.now,
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'luruka-activity-init-')),
        copy = (value) => JSON.parse(JSON.stringify(value)),
        wire = (packets) =>
            packets.map((packet) => ({ id: packet.id, payload: packet.payload.toString('hex'), seq: packet.seq }))
    let f
    Date.now = () => 1800000000000
    try {
        f = qualifiedGrowupFixture('activity-local-initialization', 201, 0, path.join(directory, 'private.sqlite'))
        f.game.syncOptimization = false
        f.store.transact(f.session.id, 0, (state) => {
            state.activities[60002].quick_unlock_status = 0
            // A due ordinary observer must still write outside the activity
            // domain. This is a clock checkpoint, not a fabricated reward.
            const interval = Number(f.tables.get('game').find((row) => row.title === 'STAMINA_TIME').value)
            state.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val = '10'
            state.player.attr_infos.attrs.find((row) => row.attr_id === 200030).attr_val = String(
                f.game.clock() - interval,
            )
            state.staminaRecovery.full = false
        })
        f.store.flushPending()
        const before = copy(f.state()),
            disk = committedPlayer(f.store, f.session.id),
            request = f.protocol.byName.get('CSProtoActivityConditionOpen'),
            frame = { id: request.id, seq: 70031, payload: f.protocol.encode(request.req, { u32: 60002 }) },
            transact = f.store.transact.bind(f.store),
            abort = Error('baseline-draft-only')
        let expectedState, expectedWire
        // Run the original mutable path from the exact same state. Abort only
        // after observers and every packet have executed, before publication.
        f.store.transact = (id, message, fn, options) =>
            message === request.id
                ? transact(
                      id,
                      message,
                      (state, context) => {
                          expectedWire = wire(fn(state, context))
                          expectedState = copy(state)
                          throw abort
                      },
                      { ...options, local: false, asyncCommit: false },
                  )
                : transact(id, message, fn, options)
        try {
            assert.throws(
                () => f.game.dispatch(f.session, frame, () => true),
                (error) => error === abort,
            )
        } finally {
            f.store.transact = transact
        }
        assert(expectedWire?.length)
        assert.equal(expectedState.activities[60002].quick_unlock_status, 1)
        assert.equal(expectedState.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val, '11')
        assert.deepEqual(copy(f.state()), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        const encode = f.protocol.encode,
            activity = f.protocol.byName.get('CSProtoActivitySync')
        f.protocol.encode = function (type, ...args) {
            if (type === activity.rsp) throw Error('activity-local-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame, () => true), /activity-local-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(copy(f.state()), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        const packets = f.game.dispatch(f.session, frame, () => true)
        assert(Array.isArray(packets), 'the real file-backed owner remains synchronously durable')
        assert.deepEqual(wire(packets), expectedWire)
        assert.deepEqual(copy(f.state()), expectedState)
        const saved = committedPlayer(f.store, f.session.id)
        assert.equal(saved.revision, disk.revision + 1)
        assert.equal(saved.persisted.activities[60002].quick_unlock_status, 1)
        assert.equal(saved.persisted.player.attr_infos.attrs.find((row) => row.attr_id === 3).attr_val, '11')
    } finally {
        f?.store.close()
        Date.now = realNow
    }
})
