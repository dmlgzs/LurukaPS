import test from 'node:test'
import assert from 'node:assert/strict'
import { serialize, Serializer, Deserializer } from 'node:v8'
import { sealSession, openSession, sessionSnapshotCodec } from '../src/session-snapshot.js'

test('private snapshots preserve graph values, aliases, cycles and large counters', () => {
    const shared = { n: 9007199254740993n, zero: -0, missing: undefined }
    const value = { a: shared, b: shared, map: new Map([['one', shared]]), set: new Set([shared]), nan: NaN }
    value.self = value
    const saved = sealSession(value)
    shared.n = 1n
    const first = openSession(saved)
    assert.equal(first.a.n, 9007199254740993n)
    assert.equal(first.a, first.b)
    assert.equal(first.map.get('one'), first.a)
    assert(first.set.has(first.a))
    assert.equal(first.self, first)
    assert(Object.is(first.a.zero, -0))
    assert(Object.hasOwn(first.a, 'missing'))
    assert(Number.isNaN(first.nan))
    first.a.n = 2n
    assert.equal(openSession(saved).a.n, 9007199254740993n)
})

test('each decoder owns typed-array bytes and cannot modify another reader or the sealed buffer', () => {
    const buffer = new ArrayBuffer(24)
    const wire = new Uint8Array(buffer, 4, 8)
    wire.set([1, 2, 3, 4])
    const value = { wire, other: new DataView(buffer, 5, 4), bytes: Buffer.from([5, 6]) }
    const saved = sealSession(value)
    const original = Buffer.from(saved)
    wire[0] = 100
    const first = openSession(saved)
    const second = openSession(saved)
    assert.deepEqual([...first.wire], [1, 2, 3, 4, 0, 0, 0, 0])
    assert.equal(first.wire.buffer, first.other.buffer)
    assert.notEqual(first.wire.buffer, second.wire.buffer)
    first.wire[1] = 99
    assert.equal(first.other.getUint8(0), 99)
    first.bytes[0] = 9
    assert.equal(second.wire[1], 2)
    assert.equal(openSession(saved).bytes[0], 5)
    assert.deepEqual(saved, original)
})

test('snapshot failure does not change prior data and Node retains the exact original V8 format', () => {
    const old = sealSession({ data: [1, 2, 3] })
    assert.throws(() => sealSession({ unsupported() {} }))
    assert.deepEqual(openSession(old), { data: [1, 2, 3] })
    assert.throws(() => openSession(Buffer.from([0, 1, 2])))
    assert.equal(sessionSnapshotCodec, process.versions.bun ? 'bun' : 'v8')
    if (!process.versions.bun) {
        const writer = new Serializer()
        writer.writeHeader()
        writer.writeValue({ data: [1, 2, 3] })
        assert.deepEqual(old, writer.releaseBuffer())
        const reader = new Deserializer(old)
        reader.readHeader()
        assert.deepEqual(reader.readValue(), openSession(old))
    }
    assert.equal(typeof serialize({ diagnostics: true }).byteLength, 'number')
})

test('Buffer views follow original base Serializer semantics and keep their backing-store alias', () => {
    const backing = new ArrayBuffer(16)
    const buffer = Buffer.from(backing, 4, 4)
    buffer.set([1, 2, 3, 4])
    const snapshot = sealSession({ buffer, view: new Uint8Array(backing, 5, 2) })
    const first = openSession(snapshot)
    assert.equal(Buffer.isBuffer(first.buffer), false)
    assert(first.buffer instanceof Uint8Array)
    assert.equal(first.buffer.buffer, first.view.buffer)
    first.buffer[1] = 99
    assert.equal(first.view[0], 99)
    assert.equal(openSession(snapshot).buffer[1], 2)
    assert.equal(buffer[1], 2)
})

test('sealing reads an enumerable accessor once without changing the caller', () => {
    let calls = 0
    const value = {
        get entry() {
            calls++
            return { n: calls }
        },
    }
    const saved = sealSession(value)
    assert.equal(calls, 1)
    assert.deepEqual(openSession(saved), { entry: { n: 1 } })
    assert.deepEqual(openSession(saved), { entry: { n: 1 } })
    assert.equal(calls, 1)
})

test('a failed accessor cannot publish a partial snapshot', () => {
    const previous = sealSession({ combat: { n: 1 } })
    let calls = 0
    assert.throws(
        () =>
            sealSession({
                get entry() {
                    calls++
                    throw Error('reject getter')
                },
            }),
        /reject getter/,
    )
    assert.equal(calls, 1)
    assert.deepEqual(openSession(previous), { combat: { n: 1 } })
})

test('shared input memory cannot connect two snapshot readers', () => {
    const input = new SharedArrayBuffer(8)
    new Uint8Array(input)[0] = 7
    if (!process.versions.bun) {
        assert.throws(() => sealSession({ input }))
        return
    }
    const saved = sealSession({ input })
    new Uint8Array(input)[0] = 9
    const first = openSession(saved)
    assert.equal(new Uint8Array(first.input)[0], 7)
    new Uint8Array(first.input)[0] = 99
    assert.equal(new Uint8Array(openSession(saved).input)[0], 7)
})
