import test from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'

test('startup codec preparation preserves current wire data and validation without first-request code generation', () => {
    const base = configuration().base,
        lazy = new Protocol(base),
        ready = new Protocol(base),
        cases = [
            ['cs.CSTryCreateWorldObj', { objs: ['216172782113783809'] }],
            [
                'cs.SCTryCreateWorldObj',
                { objs: [{ guid: '216172782113783809', agent_uid: '9007199254740993', is_new: true }] },
            ],
            ['cs.CSPing', { ping: 1, client_ts: '1800000000000' }],
        ],
        expected = cases.map(([name, value]) => lazy.encode(name, value)),
        decoded = cases.map(([name], i) => lazy.decode(name, expected[i])),
        names = cases.map(([name]) => name),
        count = ready.prepare(names),
        setup = protobuf.Type.prototype.setup
    assert(count > cases.length, 'prepare referenced nested types as well as protocol envelopes')
    assert.equal(Object.hasOwn(ready.type('cs.CSLogin'), 'encode'), false, 'unrelated codecs remain lazy')
    try {
        protobuf.Type.prototype.setup = function () {
            throw Error(`unexpected first-request generation: ${this.fullName}`)
        }
        assert.equal(ready.prepare(names), count, 'preparation is idempotent')
        for (const [i, [name, value]] of cases.entries()) {
            assert.deepEqual(ready.encode(name, value), expected[i])
            assert.deepEqual(ready.decode(name, expected[i]), decoded[i])
        }
        assert.throws(() => ready.encode('cs.CSTryCreateWorldObj', { unknown: 1 }), /Unknown field/)
        assert.throws(() => ready.encode('cs.SCTryCreateWorldObj', { objs: [{ unknown: 1 }] }), /Unknown field/)
        assert.throws(() => ready.decode('cs.CSTryCreateWorldObj', Buffer.from([0x0a, 0xff])), /range|buffer/i)
        assert.throws(() => ready.decode(undefined, Buffer.from([1])), /Unexpected request payload/)
    } finally {
        protobuf.Type.prototype.setup = setup
    }
})
