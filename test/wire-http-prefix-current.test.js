import test from 'node:test'
import assert from 'node:assert/strict'
import { FrameReader, encodeFrame } from '../src/wire.js'
import { GateGcmCipher } from '../src/wire-gcm.js'

test('HTTP prefixes on the game port get an actionable rejection while current GCM and binary length checks remain intact', () => {
    const http = new FrameReader()
    assert.deepEqual(http.feed(Buffer.from('GE')), [])
    assert.throws(
        () => http.feed(Buffer.from('T /gm/ HTTP/1.1\r\nHost: localhost\r\n\r\n')),
        /HTTP request prefix on game TCP port; use the HTTP\/API or GM web port/,
    )
    assert.throws(() => new FrameReader().feed(Buffer.from([255, 255, 255, 255])), /Invalid frame length 4294967295/)
    assert.throws(() => new FrameReader().feed(Buffer.from([0xc7, 0x45, 0x54, 0x20])), /Invalid frame length/)
    const material = Buffer.from(Array.from({ length: 40 }, (_, index) => index + 1)),
        sender = new GateGcmCipher(material, { role: 'client' }),
        receiver = new GateGcmCipher(material),
        reader = new FrameReader({ gcmCipher: receiver }),
        payload = Buffer.from([8, 1])
    try {
        const wire = encodeFrame({ id: 1001, seq: 7 }, payload, { gcmCipher: sender })
        assert.deepEqual(reader.feed(wire.subarray(0, 2)), [])
        const frames = reader.feed(wire.subarray(2))
        assert.equal(frames.length, 1)
        assert.equal(frames[0].id, 1001)
        assert.equal(frames[0].seq, 7)
        assert.deepEqual(frames[0].payload, payload)
    } finally {
        sender.dispose()
        receiver.dispose()
        material.fill(0)
    }
})
