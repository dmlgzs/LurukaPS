import test from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import { Protocol } from '../src/protocol.js'

test('field traversal retains eager values, recursive message boundaries and exact unknown-field failures', () => {
    const root = protobuf.parse(`syntax = "proto3"; package probe;
            message Leaf { uint32 value = 1; }
            message Envelope { Leaf one = 1; repeated Leaf many = 2; map<string, Leaf> named = 3; uint32 scalar = 4; }`).root,
        type = root.resolveAll().lookupType('probe.Envelope'),
        current = { checkFields: Protocol.prototype.checkFields },
        original = {
            checkFields(type, value) {
                for (const [key, v] of Object.entries(value)) {
                    const field = type.fields[key]
                    if (!field) throw Error(`Unknown field ${type.fullName}.${key}`)
                    if (field.resolvedType instanceof protobuf.Type && v != null)
                        for (const item of field.repeated ? v : field.map ? Object.values(v) : [v])
                            this.checkFields(field.resolvedType, item)
                }
            },
        },
        run = (checker, source) => {
            const events = [],
                value = source(events)
            let error
            try {
                checker.checkFields(type, value)
            } catch (caught) {
                error = { name: caught.name, message: caught.message }
            }
            return { events, error }
        },
        compare = (source, error) => {
            const before = run(original, source),
                after = run(current, source)
            assert.deepEqual(after, before)
            if (error) assert.match(after.error?.message ?? '', error)
            else assert.equal(after.error, undefined)
            return after.events
        }
    const events = compare((events) => ({
        get one() {
            events.push('one')
            return {
                get value() {
                    events.push('leaf')
                    return 1
                },
            }
        },
        get many() {
            events.push('many')
            return [{ value: 2 }]
        },
        get named() {
            events.push('named')
            return { a: { value: 3 } }
        },
    }))
    assert.deepEqual(events, ['one', 'many', 'named', 'leaf'])
    compare(() => ({ one: { unknown: 1 } }), /Unknown field \.probe\.Leaf\.unknown/)
    compare(() => ({ many: [{ value: 1 }, { unknown: 1 }] }), /Unknown field \.probe\.Leaf\.unknown/)
    compare(() => ({ named: { a: { unknown: 1 } } }), /Unknown field \.probe\.Leaf\.unknown/)
    const failedEvents = compare(
        (events) => ({
            unknown: 1,
            get one() {
                events.push('value-before-field-rejection')
                return { value: 1 }
            },
        }),
        /Unknown field \.probe\.Envelope\.unknown/,
    )
    assert.deepEqual(failedEvents, ['value-before-field-rejection'])
    compare(() => ({ one: null, many: [], named: {}, scalar: 1 }))
    compare(() => ({ one: undefined }))
})
