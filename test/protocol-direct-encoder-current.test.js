import assert from 'node:assert/strict'
import test from 'node:test'
import protobuf from 'protobufjs'
import { DirectEncoder } from '../src/protocol-encoder.js'
import { Protocol } from '../src/protocol.js'
import { decodeWithRows, sameSignature, SentRow } from '../src/sync-rows.js'
import { optimizeSyncPackets } from '../src/sync-delta.js'

const protocol = new Protocol()
// protobufjs alone, as Protocol.encode() falls back to it.
const original = (type, value) => {
    protocol.checkFields(type, value)
    const message = type.fromObject(value),
        error = type.verify(message)
    if (error) throw Error(`${type.fullName.slice(1)}: ${error}`)
    return Buffer.from(type.encode(message).finish())
}
let seed = 7
const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return Math.floor((seed / 4294967296) * n)
}
const pick = (list) => list[random(list.length)]
const unsigned = [0, 1, 127, 128, 16384, 4294967295, '4', '4294967295'],
    integers = [0, 1, -1, -0, 2147483647, -2147483648],
    reals = [0, -0, 1.5, 0.1, -3e30, Infinity],
    longs = [
        '0',
        '-1',
        '9223372036854775807',
        '-9223372036854775808',
        -1,
        2 ** 53 - 1,
        -4294967297,
        '-4503599627370497',
    ]
const samples = {
    uint32: unsigned,
    fixed32: unsigned.slice(0, 6),
    int32: integers,
    sint32: integers,
    float: reals,
    double: reals,
    int64: longs,
    sint64: longs,
    uint64: ['0', '4294967296', '9007199254740993', '18446744073709551615', 0, 7, 2 ** 53 - 1],
    bool: [true, false],
    string: ['', 'a', '中文字', '😀', 'é'.repeat(70)],
    bytes: ['', 'AAAA', 'aGVsbG8=', Buffer.from('xyz'), new Uint8Array(300)],
}
const odd = [null, undefined, '007', -5, 1.7, NaN, {}, [], true, 'AAA', '\ud800', 4294967296, 1n, { low: 1, high: 0 }]
function make(type, depth, oddity) {
    const value = random(3) ? {} : Object.create(null)
    for (const field of type.fieldsArray) {
        if (!field.required && random(10) < (depth > 2 ? 8 : 3)) continue
        const one = () => {
            if (oddity && !random(oddity)) return pick(odd)
            if (field.resolvedType instanceof protobuf.Enum) return pick(Object.values(field.resolvedType.values))
            if (field.resolvedType) return depth > 5 ? {} : make(field.resolvedType, depth + 1, oddity)
            return pick(samples[field.type])
        }
        value[field.name] = field.repeated ? Array.from({ length: random(4) }, one) : one()
    }
    if (oddity && !random(oddity * 3)) value.unknown_name = 1
    return value
}

test('every response encodes to the protobufjs bytes or its exact error', () => {
    const outcome = (run) => {
        try {
            return run().toString('hex')
        } catch (error) {
            return 'error ' + error.message
        }
    }
    let direct = 0
    for (const name of new Set(protocol.entries.map((entry) => entry.rsp).filter(Boolean))) {
        const type = protocol.type(name)
        for (const oddity of [0, 0, 30, 5]) {
            const value = make(type, 0, oddity),
                expected = outcome(() => original(type, value))
            assert.equal(
                outcome(() => protocol.encode(name, value)),
                expected.replace(type.fullName.slice(1) + ': ', name + ': '),
                name,
            )
            const bytes = new DirectEncoder().encode(type, value)
            if (bytes && !name.includes('Activity')) {
                direct++
                assert.equal(bytes.toString('hex'), expected, name)
            }
        }
    }
    assert(direct > 1000, `only ${direct} values took the direct path`)
})

test('a getter that encodes or throws cannot corrupt the outer message', () => {
    const type = protocol.type('cs.FightAttr')
    const attrs = [{ attr_id: 1, attr_val: '5' }]
    const nested = {
        get attrs() {
            protocol.encode('cs.FightAttr', { attrs: [{ attr_id: 9, attr_val: '-9' }] })
            return attrs
        },
    }
    assert.deepEqual(protocol.encode('cs.FightAttr', nested), original(type, { attrs }))
    const broken = {
        get attrs() {
            throw Error('not loaded')
        },
    }
    assert.throws(() => protocol.encode('cs.FightAttr', broken), /not loaded/)
    assert.deepEqual(protocol.encode('cs.FightAttr', { attrs }), original(type, { attrs }))
})

const hero = (guid, value) => ({
    hero_guid: String(guid),
    hero_conf_id: 3,
    type: 1,
    modules: [{ module_type: 4, sub_modules: [{ attrs: { attrs: [{ attr_id: 5, attr_val: String(value) }] } }] }],
})
const guid = (i) => String(216172782113984315n + BigInt(i))
const heroes = (change = {}) => ({
    heros: Array.from({ length: 120 }, (_, i) => hero(guid(i), change[i] ?? i)),
})
const packet = (name, value) => {
    const entry = protocol.byName.get(name)
    return { id: entry.id, payload: protocol.encode(entry.rsp, value) }
}
const decode = (sent) => protocol.decode(protocol.byId.get(sent.id).rsp, sent.payload)

test('rows recorded as bytes decide later deltas exactly as decoded rows do', () => {
    const session = { id: 1 },
        log = []
    const send = (value, request = 'CSProtoSkillStop') => {
        const sent = packet('CSProtoHeroAttrInfoSync', value)
        log.push(optimizeSyncPackets(protocol, session, [sent], request).map(decode))
    }
    send(heroes(), 'CSProtoEnterGame')
    send(heroes())
    send(heroes({ 7: -70, 119: 9 }))
    // Too short to split: these rows are compared as decoded text.
    send({ heros: [hero(guid(7), -70), hero(guid(8), 1)] })
    send(heroes({ 7: -70 }))
    assert.deepEqual(
        log.map((packets) => packets.flatMap(({ heros }) => heros.map((row) => row.hero_guid))),
        [heroes().heros.map((row) => row.hero_guid), [], [guid(7), guid(119)], [guid(8)], [guid(8), guid(119)]],
    )
    assert.deepEqual(log[2][0].heros[0], decode(packet('CSProtoHeroAttrInfoSync', heroes({ 7: -70 }))).heros[7])
})

test('splitting keeps the surrounding fields and every row', () => {
    const pets = Array.from({ length: 200 }, (_, i) => ({ guid: guid(i), config_id: 100 + i, lv: 1 })),
        value = { pet_infos: { pets, guid: [guid(900)] }, lock_box_id: [3, 4] },
        sent = packet('CSProtoPetInfoSync', value),
        full = decode(sent),
        split = decodeWithRows(protocol, 'CSProtoPetInfoSync', sent.payload)
    const { pets: rows, ...info } = split.pet_infos,
        { pets: expected, ...expectedInfo } = full.pet_infos
    assert.deepEqual({ ...split, pet_infos: info }, { ...full, pet_infos: expectedInfo })
    assert(rows.every((row) => row instanceof SentRow))
    assert.deepEqual(
        rows.map((row) => row.value),
        expected,
    )
    assert.deepEqual(
        rows.map((row) => row.guid),
        expected.map((row) => row.guid),
    )
    assert.equal(sameSignature(rows[0], JSON.stringify(expected[0])), true)
    assert.equal(sameSignature(JSON.stringify(expected[1]), rows[0]), false)
    assert.equal(sameSignature(undefined, rows[0]), false)
    // Short packets and other messages keep the ordinary decoder.
    assert.equal(decodeWithRows(protocol, 'CSProtoTaskSync', sent.payload), null)
    assert.equal(decodeWithRows(protocol, 'CSProtoPetInfoSync', packet('CSProtoPetInfoSync', {}).payload), null)
})
