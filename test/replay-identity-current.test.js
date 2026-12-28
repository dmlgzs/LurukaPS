import assert from 'node:assert/strict'
import test from 'node:test'
import { ReplayWindow } from '../src/replay.js'

test('a resend must repeat the exact request bytes', () => {
    const window = new ReplayWindow(),
        frame = (payload, id = 7, seq = 1) => ({ id, seq, payload: Buffer.from(payload) }),
        reply = [Buffer.from('reply')]
    window.save(frame('body'), reply)
    assert.equal(window.find(frame('body')), reply)
    for (const other of [frame('bodx'), frame('body!'), frame(''), frame('body', 8)])
        assert.throws(() => window.find(other), /Sequence reused/)
})

test('an oversized request keeps only a digest and is still recognised', () => {
    const limit = 64 * 1024,
        reply = [Buffer.from('reply')],
        frame = (size, fill = 1) => ({ id: 7, seq: 1, payload: Buffer.alloc(size, fill) })
    for (const size of [limit, limit + 1]) {
        const window = new ReplayWindow()
        window.save(frame(size), reply)
        const held = window.cache.get(1).key
        assert.equal(held.payload === undefined, size > limit)
        assert.equal(window.find(frame(size)), reply)
        for (const other of [frame(size, 2), frame(size - 1), frame(size + 1), { ...frame(size), id: 8 }])
            assert.throws(() => window.find(other), /Sequence reused/)
    }
    const entry = new ReplayWindow()
    entry.save(frame(limit + 1), reply, { resetSequence: true })
    assert.equal(entry.entryIdentity.key.payload, undefined)
    assert.equal(entry.find(frame(limit + 1)), reply)
})
