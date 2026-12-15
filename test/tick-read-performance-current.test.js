import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { medicineDraft } from '../src/medicine-state.js'
import { homeTimersSleeping, scheduleHomeTimers } from '../src/home-deadlines.js'

test('idle deadlines expire on the earliest real clock and invalidate by owner, generation and clock regression', () => {
    const session = {},
        tables = {},
        token = Symbol()
    const state = {
        home: {
            productionJobs: { a: [{ kind: 'hatch', start: 140, count: 1, seconds: 40, reportedPhase: 1 }] },
            ranches: { a: { product_pets: [{ drop_times: [{ time: 130 }] }] } },
            collectionProduction: {
                a: { pet: '2', clocks: [{ next: 125 }] },
                b: { blocked: true, clocks: [{ next: 101 }] },
            },
        },
        homeExchange: { box: [{ shippingAt: 120 }] },
        medicine: { cooldowns: { a: { expire: 110 }, b: { expire: 102, expiryNotified: true } } },
    }
    const sleep = (at) => homeTimersSleeping(session, token, tables, null, at)
    const check = (at) => {
        scheduleHomeTimers(session, token, tables, null, state, 100, 160)
        assert(sleep(at - 1))
        assert(!sleep(at))
    }
    check(110)
    assert(!sleep(99))
    assert(!homeTimersSleeping({}, token, tables, null, 105))
    assert(!homeTimersSleeping(session, Symbol(), tables, null, 105))
    assert(!homeTimersSleeping(session, token, {}, null, 105))
    delete state.medicine
    check(120)
    delete state.homeExchange
    check(125)
    delete state.home.collectionProduction
    check(130)
    delete state.home.ranches
    check(140)
})

function freeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
    for (const child of Object.values(value)) freeze(child)
    return Object.freeze(value)
}

test('idle ticks borrow versioned reads while an elapsed deadline still commits atomically after codec retry', () => {
    const f = achievementFixture('tick-read-performance-current'),
        { store, game, session, protocol } = f,
        id = session.id,
        get = store.playerById.get,
        load = store.load,
        read = store.read,
        encode = protocol.encode
    let now = 1800000000,
        reads = 0,
        loads = 0
    game.clock = () => now
    const tick = () => game.tick(id, session),
        saved = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(id),
        changes = () => store.db.prepare('SELECT total_changes() AS n').get().n
    try {
        tick()
        store.transact(id, 0, (state) => {
            medicineDraft(state).cooldowns[19] = { expire: now + 2 }
        })
        store.playerById.get = function (...args) {
            reads++
            return get.apply(this, args)
        }
        store.load = function (...args) {
            loads++
            return load.apply(this, args)
        }
        store.read = function (account, fn, ...args) {
            return read.call(this, account, (state) => fn(freeze(state)), ...args)
        }
        const before = saved(),
            count = changes()
        assert.deepEqual(tick(), [])
        assert.equal(reads, 0, 'the committed image serves the first tick')
        store.releaseReadSnapshot(session)
        assert.deepEqual(tick(), [])
        assert.equal(reads, 1)
        assert.deepEqual(tick(), [])
        assert.equal(reads, 1, 'unchanged SQL state is parsed only once per live session')
        assert.equal(loads, 0, 'due checks never request a mutable full-profile copy')
        assert.deepEqual(saved(), before)
        assert.equal(changes(), count)

        store.transact(
            id,
            0,
            (state) => {
                state.tickReadMarker = 1
            },
            { defer: true },
        )
        const pending = store.pending.get(id)
        loads = 0
        reads = 0
        assert.deepEqual(tick(), [])
        assert.equal(loads, 0)
        assert.equal(reads, 0, 'pending state is borrowed without SQL or cloning')
        assert.equal(store.pending.get(id), pending)
        assert.equal(Object.isFrozen(pending.state), true, 'all active due predicates accept read-only state')
        assert.deepEqual(saved(), before)

        now += 2
        protocol.encode = function (type, ...args) {
            if (type === protocol.byName.get('SCProtoMedicineInfo').rsp) throw Error('tick-expiry-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(tick, /tick-expiry-codec/)
        assert.equal(store.pending.get(id), pending)
        assert.equal(pending.state.medicine.cooldowns[19].expiryNotified, undefined)
        assert.deepEqual(saved(), before)

        protocol.encode = encode
        const packets = tick(),
            notice = packets.find((packet) => packet.id === protocol.byName.get('SCProtoMedicineInfo').id)
        assert(notice, 'elapsed deadline is evaluated again even when the read token is unchanged')
        assert.deepEqual(protocol.decode(protocol.byName.get('SCProtoMedicineInfo').rsp, notice.payload).infos, [
            { type: 19, cd_expire: 0 },
        ])
        assert.equal(saved().revision, before.revision + 1)
        assert.equal(JSON.parse(saved().state).tickReadMarker, 1)
        assert.equal(JSON.parse(saved().state).medicine.cooldowns[19].expiryNotified, true)
        assert.equal(store.pending.has(id), false)
        reads = 0
        loads = 0
        const committed = saved(),
            committedChanges = changes()
        assert.deepEqual(tick(), [])
        assert.equal(reads, 0, 'the new committed image replaces the expired medicine snapshot')
        assert.equal(
            store.read(id, (s) => s.medicine.cooldowns[19].expiryNotified, { cacheKey: session }),
            true,
        )
        store.releaseReadSnapshot(session)
        assert.deepEqual(tick(), [])
        assert.equal(reads, 1, 'durable commit invalidates the saved snapshot')
        assert.deepEqual(tick(), [])
        assert.equal(reads, 1)
        assert.equal(loads, 0)
        assert.deepEqual(saved(), committed)
        assert.equal(changes(), committedChanges)

        // A later deferred edit and flush must invalidate a previously warm SQL snapshot.
        store.transact(
            id,
            0,
            (state) => {
                state.tickReadMarker = 2
            },
            { defer: true },
        )
        store.flushPending()
        reads = 0
        assert.deepEqual(tick(), [])
        assert.equal(reads, 0, 'the new token reads the flushed JSON without reloading the player')
        assert.equal(
            store.read(id, (state) => state.tickReadMarker, { cacheKey: session }),
            2,
        )
        store.releaseReadSnapshot(session)
        reads = 0
        assert.deepEqual(tick(), [])
        assert.equal(reads, 1, 'disconnect cleanup releases the owner snapshot even if the session is retained')
    } finally {
        store.playerById.get = get
        store.load = load
        store.read = read
        protocol.encode = encode
        store.close()
    }
})
