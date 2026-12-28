import test from 'node:test'
import assert from 'node:assert/strict'
import { ReplayWindow } from '../src/replay.js'

test('a busy connection retains one reply and bounded receipts through gaps and large jumps', () => {
    const w = new ReplayWindow(),
        f = (seq) => ({ seq, id: 1, payload: Buffer.alloc(0) })
    for (let i = 1; i <= 1024; i++) {
        if (i === 900) continue
        assert.equal(w.find(f(i)), null)
        w.save(f(i), [Buffer.alloc(8192)])
    }
    assert.equal(w.bytes, 8192)
    assert.equal(w.cache.size, 1)
    assert.equal(w.processed.size, 255)
    assert.equal(w.find(f(900)), null)
    w.save(f(900), [])
    assert.throws(() => w.find(f(1024)), /resynchronization/)
    w.invalidate()
    assert.throws(() => w.find(f(900)), /outside/)
    w.save(f(0x70000000), [])
    assert.equal(w.processed.size, 1)
    assert.throws(() => w.find(f(1024)), /outside/)
})

test('fresh full-reconnect epoch admits unseen lower arrivals within its bounded window and keeps their receipts', () => {
    const window = new ReplayWindow(1024, 16),
        entry = { seq: 21, id: 5001, payload: Buffer.from('full-entry') },
        frame = (seq) => ({ seq, id: 10807, payload: Buffer.from('hatred') })
    window.save(entry, [Buffer.from('entry')], { resetSequence: true })
    assert.equal(window.find(entry)[0].toString(), 'entry')
    for (const seq of [10, 11, 12, 13, 14, 15, 16, 8]) {
        assert.equal(window.find(frame(seq)), null, 'first arrival must be admitted even below the first received10')
        window.save(frame(seq), [Buffer.from(String(seq))])
    }
    assert.equal(window.high, 16)
    assert.equal(window.floor, 0)
    assert.equal(window.find(frame(8))[0].toString(), '8', 'cached last response remains a retry, not another mutation')
    assert.throws(() => window.find({ ...frame(8), payload: Buffer.from('changed') }), /different/)
    window.invalidate()
    assert.throws(() => window.find(frame(8)), /outside/)
    assert.throws(() => window.find(frame(0xffffffff)), /outside/)
    assert.equal(window.find(frame(9)), null)
    window.save(frame(26), [])
    assert.throws(() => window.find(frame(9)), /outside/)
    assert(window.processed.size <= 16)
    assert(window.cache.size <= 16)
    window.save(entry, [], { resetSequence: true })
    assert.throws(() => window.find(frame(0xffffffff)), /outside/, 'a fresh positive counter cannot start behind zero')
})
test('replay window bounds memory and rejects reused/expired sequences', () => {
    const window = new ReplayWindow(8, 2),
        f = (n) => ({ seq: n, id: 1, payload: Buffer.from('x') })
    window.save(f(1), [Buffer.from('abc')])
    assert.equal(window.find(f(1))[0].toString(), 'abc')
    assert.throws(() => window.find({ ...f(1), payload: Buffer.from('y') }), /different/)
    window.save(f(2), [Buffer.from('def')])
    assert.throws(() => window.find(f(1)), /resynchronization|outside/)
    window.save(f(3), [Buffer.from('ghi')])
    assert(window.bytes <= 8)
    assert.throws(() => window.find(f(1)), /outside/)
    assert.equal(window.find(f(4)), null)
})
test('uint32 rollover advances while zero-sequence messages are uncached', () => {
    const window = new ReplayWindow()
    const f = (seq) => ({ seq, id: 5002, payload: Buffer.alloc(0) })
    window.save(f(0xffffffff), [])
    assert.equal(window.find(f(1)), null)
    window.save(f(1), [])
    assert.throws(() => window.find(f(0xfffffffe)), /outside/)
    assert.equal(window.find(f(0)), null)
})

test('unsolicited updates invalidate cached state without permitting old mutations to replay', () => {
    const window = new ReplayWindow(),
        frame = { seq: 9, id: 6110, payload: Buffer.from('start') }
    window.save(frame, [Buffer.from('old queue')])
    window.invalidate()
    assert.equal(window.bytes, 0)
    assert.throws(() => window.find(frame), /outside/)
    assert.equal(window.find({ ...frame, seq: 10 }), null)
})

test('actual reconnect trace accepts first arrival in a sequence gap without rewinding high watermark', () => {
    const w = new ReplayWindow(),
        f = (seq) => ({ seq, id: 10807, payload: Buffer.from('hatred') })
    for (const seq of [3727, 3732, 3733, 3734, 3735, 3736, 3737, 3738, 3731]) {
        assert.equal(w.find(f(seq)), null)
        w.save(f(seq), [Buffer.from(String(seq))])
    }
    assert.equal(w.high, 3738)
    assert.equal(w.find(f(3731))[0].toString(), '3731')
    assert.throws(() => w.find({ ...f(3731), payload: Buffer.from('different') }), /different/)
    assert.throws(() => w.find(f(3738)), /resynchronization/)
    w.invalidate()
    assert.throws(() => w.find(f(3731)), /outside/)
    assert.equal(w.find(f(3730)), null)
    assert.throws(() => w.find(f(3726)), /outside/)
})
test('evicted late responses retain mutation receipts and window bounds across uint32 wrap', () => {
    const w = new ReplayWindow(1, 8),
        f = (seq) => ({ seq, id: 6110, payload: Buffer.from('spend') })
    for (const seq of [0xfffffffc, 2, 0xfffffffe]) {
        assert.equal(w.find(f(seq)), null)
        w.save(f(seq), [Buffer.from('large')])
    }
    assert.equal(w.bytes, 0)
    assert.equal(w.high, 2)
    assert.throws(() => w.find(f(0xfffffffe)), /outside/)
    w.save(f(10), [])
    assert.throws(() => w.find(f(1)), /outside/)
    assert(w.processed.size <= 8)
    assert(w.cache.size <= 8)
})

test('full entry resets the client sequence epoch while entry retries stay bounded and ordinary replay protection remains', () => {
    const window = new ReplayWindow(16, 8),
        entry = { seq: 921, id: 5001, payload: Buffer.from('full-entry') },
        next = { seq: 6, id: 9948, payload: Buffer.alloc(0) }
    window.save(entry, [Buffer.from('full')], { resetSequence: true })
    assert.equal(window.find(entry)[0].toString(), 'full')
    assert.equal(window.high, null, 'the prior entry number does not seed the new client counter')
    assert.equal(window.find(next), null)
    assert.equal(window.bytes, 0, 'first post-entry traffic releases the old response')
    assert.throws(() => window.find(entry), /resynchronization/, 'old entry cannot seed the fresh counter again')
    window.save(next, [Buffer.from('query')])
    assert.equal(window.high, 6)
    assert.throws(() => window.find({ ...next, id: 6110, payload: Buffer.from('spend') }), /different/)
    window.invalidate()
    assert.throws(() => window.find(next), /outside/)
    assert.equal(window.find({ ...next, seq: 7 }), null)

    // A full response too large for the byte budget retains only a receipt.
    const tiny = new ReplayWindow(1, 8)
    tiny.save(entry, [Buffer.from('large')], { resetSequence: true })
    assert.equal(tiny.bytes, 0)
    assert.throws(() => tiny.find(entry), /resynchronization/)
    assert.equal(tiny.find(next), null)
    window.save(entry, [Buffer.from('full')], { resetSequence: true })
    window.invalidate()
    assert.throws(() => window.find(entry), /resynchronization/)
    assert.equal(window.find(next), null)
})
