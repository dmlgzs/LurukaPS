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
