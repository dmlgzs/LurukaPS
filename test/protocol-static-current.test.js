import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import protobuf from 'protobufjs'
import { Protocol } from '../src/protocol.js'
import { configuration } from '../src/config.js'
import { generateProtocolCodecs } from '../scripts/protocol-codecs.mjs'

async function generated(protocol, directory) {
    const { source, count } = generateProtocolCodecs(protocol),
        file = path.join(directory, 'codecs.mjs')
    // Test the generated module with this exact installed dependency, even
    // when the OS temporary directory is outside the project's module tree.
    fs.writeFileSync(file, source.replace("'protobufjs'", JSON.stringify(import.meta.resolve('protobufjs'))))
    const { default: codecs } = await import(pathToFileURL(file).href)
    assert.equal(codecs.entries.length, count)
    return codecs
}

test('static codecs preserve proto2 validation, nested values, maps, oneofs, bytes and complete 64-bit values', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-static-codecs-'))
    try {
        fs.mkdirSync(path.join(directory, 'configs'))
        fs.mkdirSync(path.join(directory, 'proto/lua/proto'), { recursive: true })
        fs.writeFileSync(
            path.join(directory, 'configs/protocol.json'),
            JSON.stringify([{ id: 1, name: 'CSProbe', req: 'probe.Envelope' }]),
        )
        const idl = path.join(directory, 'proto/lua/proto/probe.proto')
        fs.writeFileSync(
            idl,
            `syntax = "proto2"; package probe;
            enum Choice { FIRST = 0; SECOND = 1; }
            message Leaf { optional uint32 value = 1 [default = 7]; }
            message Envelope {
              required uint64 id = 1; optional sint64 signed = 2; optional fixed64 fixed = 3;
              repeated uint64 ids = 4 [packed = true]; map<string, Leaf> named = 5;
              optional Leaf leaf = 6; oneof selection { bytes raw = 7; string text = 8; }
              optional Choice choice = 9; repeated Leaf children = 10;
            }`,
        )
        const reflection = new Protocol(directory, { prepareCodecs: true }),
            codecs = await generated(reflection, directory),
            first = new Protocol(directory, { codecs }),
            second = new Protocol(directory, { codecs }),
            type = first.type('probe.Envelope'),
            other = second.type('probe.Envelope'),
            sample = {
                id: '18446744073709551615',
                signed: '-9223372036854775808',
                fixed: '18446744073709551615',
                ids: ['0', '9007199254740993', '18446744073709551615'],
                named: { nested: { value: 3 } },
                leaf: {},
                raw: Buffer.from([0, 255, 1]).toString('base64'),
                choice: 1,
                children: [{ value: 4 }, {}],
            },
            compare = (value) => {
                const bytes = reflection.encode('probe.Envelope', value)
                assert.deepEqual(first.encode('probe.Envelope', value), bytes)
                assert.deepEqual(first.decode('probe.Envelope', bytes), reflection.decode('probe.Envelope', bytes))
            }
        assert.notEqual(type.ctor, other.ctor, 'constructors and mutable prototypes belong to one root')
        assert.equal(type.ctor.$type, type)
        assert.equal(other.ctor.$type, other)
        type.ctor.prototype.localProbe = true
        assert.equal(other.ctor.prototype.localProbe, undefined)
        reflection.prepare()
        // Reject every attempt at runtime setup or constructor generation.
        const setup = protobuf.Type.prototype.setup,
            constructor = protobuf.Type.generateConstructor
        try {
            protobuf.Type.prototype.setup = () => {
                throw Error('unexpected runtime codec generation')
            }
            protobuf.Type.generateConstructor = () => {
                throw Error('unexpected runtime constructor generation')
            }
            assert.equal(new Protocol(directory, { codecs }).staticCodecs, codecs.entries.length)
            first.prepare()
            compare(sample)
            compare({ id: '0', text: 'hello' })
            assert.throws(() => first.encode('probe.Envelope', { ...sample, unknown: 1 }), /Unknown field/)
            assert.throws(() => first.encode('probe.Envelope', { ...sample, leaf: { unknown: 1 } }), /Unknown field/)
            assert.match(type.verify({ id: 1, raw: Buffer.alloc(0), text: 'conflict' }), /multiple values/)
            assert.throws(() => first.decode('probe.Envelope', Buffer.alloc(0)), /missing required/)
            assert.throws(() => first.decode('probe.Envelope', Buffer.from([8, 0x80])), /range|buffer/i)
        } finally {
            protobuf.Type.prototype.setup = setup
            protobuf.Type.generateConstructor = constructor
        }
        // A valid new IDL remains usable through the original reflection path.
        fs.appendFileSync(idl, '\nmessage Added { optional string value = 1; }\n')
        const warn = console.warn,
            warnings = []
        try {
            console.warn = (message) => warnings.push(message)
            const changed = new Protocol(directory, { codecs })
            assert.notEqual(changed.codecSignature, codecs.signature)
            assert.deepEqual(changed.decode('probe.Added', changed.encode('probe.Added', { value: 'new' })), {
                value: 'new',
            })
            assert.equal(warnings.length, 1)
        } finally {
            console.warn = warn
        }
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('current active schemas use static codecs without changing Protocol wire checks or the battle ReportReader', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-active-codecs-'))
    try {
        const base = configuration().base,
            reflection = new Protocol(base, { prepareCodecs: true }),
            codecs = await generated(reflection, directory),
            ready = new Protocol(base, { codecs }),
            cases = [
                ['cs.CSTryCreateWorldObj', { objs: ['216172782113783809'] }],
                ['cs.SCTryCreateWorldObj', { objs: [{ guid: '216172782113783809', agent_uid: '9007199254740993' }] }],
                ['cs.CSPing', { ping: 1, client_ts: '1800000000000' }],
                [
                    'cs.BattleInfoReduce',
                    {
                        base_time: '9007199254740993',
                        uint64_dic: ['18446744073709551615', '216172782113783809'],
                    },
                ],
            ]
        assert(codecs.entries.length > 1000)
        assert.equal(ready.staticCodecs, codecs.entries.length)
        for (const [name] of codecs.entries) {
            const actual = ready.type(name),
                expected = reflection.type(name)
            for (const field of actual.fieldsArray)
                assert.deepEqual(
                    actual.ctor.prototype[field.name],
                    expected.ctor.prototype[field.name],
                    `${name}.${field.name} inherited default`,
                )
        }
        for (const [name, value] of cases) {
            const bytes = reflection.encode(name, value)
            assert.deepEqual(ready.encode(name, value), bytes)
            assert.deepEqual(ready.decode(name, bytes), reflection.decode(name, bytes))
            assert(Object.hasOwn(ready.type(name), 'encode'))
        }
    } finally {
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
