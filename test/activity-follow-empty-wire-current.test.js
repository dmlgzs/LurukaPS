import test from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Protocol } from '../src/protocol.js'
import { configuration } from '../src/config.js'
import { generateProtocolCodecs } from '../scripts/protocol-codecs.mjs'
import { petModelFixture } from './pet-model-fixture.js'

// Model the current native ListDecorator.Read: an absent field leaves the
// pooled property null; a present packed segment constructs a list first,
// even when its payload has zero elements. Ordinary protobufjs decoding
// normalizes both to[] and would hide the actual client failure.
function nativeClaimedTypes(bytes) {
    const reader = protobuf.Reader.create(bytes)
    let result = null
    while (reader.pos < reader.len) {
        const tag = reader.uint32()
        if (tag >>> 3 !== 3) {
            reader.skipType(tag & 7)
            continue
        }
        result ??= []
        if ((tag & 7) === 2) {
            const size = reader.uint32(),
                end = reader.pos + size
            while (reader.pos < end) result.push(reader.uint32())
            assert.equal(reader.pos, end)
        } else {
            assert.equal(tag & 7, 0)
            result.push(reader.uint32())
        }
    }
    return result
}
function nested(protocol, name, bytes, fields) {
    if (!fields.length) return [bytes]
    const [fieldName, ...rest] = fields,
        field = protocol.type(name).fields[fieldName],
        reader = protobuf.Reader.create(bytes),
        found = []
    while (reader.pos < reader.len) {
        const tag = reader.uint32()
        if (tag >>> 3 === field.id) {
            assert.equal(tag & 7, 2)
            found.push(...nested(protocol, field.resolvedType.fullName.slice(1), reader.bytes(), rest))
        } else reader.skipType(tag & 7)
    }
    return found
}
test('ActFollow uses a present empty packed claimedTypes field, without a sentinel claim or changes to populated lists', () => {
    const protocol = new Protocol(configuration().base)
    assert.equal(nativeClaimedTypes(Buffer.alloc(0)), null)
    assert.deepEqual(protocol.encode('cs.ActFollow', { claimed_types: [] }), Buffer.from([0x1a, 0x00]))
    assert.deepEqual(nativeClaimedTypes(protocol.encode('cs.ActFollow', {})), [])
    protocol.prepare([protocol.byName.get('CSProtoActivitySync').rsp])
    assert.deepEqual(nativeClaimedTypes(protocol.encode('cs.ActFollow', { claimed_types: [] })), [])
    assert.deepEqual(nativeClaimedTypes(protocol.encode('cs.ActFollow', { claimed_types: [2] })), [2])
    assert.equal(protocol.encode('cs.ProtoNullRsp', {}).length, 0)
})

test('10400 login follow snapshot initializes the native list; follow reward still grants80 once and then reports type2', () => {
    const f = petModelFixture('follow-empty-wire-current')
    try {
        const event = f.tables.get('game_events').find((row) => row.type === 150),
            [, taskId] = event.condition.split('#').map(Number)
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            state.taskRecords = [{ task_id: taskId, count: 1 }]
        })
        const snapshot = f.call('EnterGame', { open_id: f.name }, {}),
            sync = f.protocol.byName.get('CSProtoActivitySync'),
            follows = (packets) =>
                packets
                    .filter((packet) => packet.id === sync.id)
                    .flatMap((packet) =>
                        nested(f.protocol, sync.rsp, packet.payload, ['activitys', 'data', 'activity_follow']),
                    )
        assert.deepEqual(follows(snapshot).map(nativeClaimedTypes), [[]])
        assert.deepEqual(f.state().activities[event.id].follow?.claimed_types ?? [], [])
        const before = f.state().player.basic_info.diamond,
            group = f.tables.find('game_events_follow_group', event.systemId),
            followId = Number(group.showType.split('|')[0]),
            response = f.call('ActivityFollowReward', { activity_id: event.id, follow_id: followId })
        assert.equal(f.state().player.basic_info.diamond, before + 80)
        assert.deepEqual(follows(response).map(nativeClaimedTypes), [[2]])
        assert.deepEqual(f.state().activities[event.id].follow.claimed_types, [2])
    } finally {
        f.store.close()
    }
})

test('AOT static codecs keep the same empty-list wire behavior inside ActivitySync after preparation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-static-wire-')),
        file = path.join(dir, 'codecs.mjs'),
        cfg = configuration(),
        reflection = new Protocol(cfg.base, { prepareCodecs: true })
    try {
        const generated = generateProtocolCodecs(reflection)
        fs.writeFileSync(
            file,
            generated.source.replace("'protobufjs'", JSON.stringify(import.meta.resolve('protobufjs'))),
        )
        const codecs = (await import(pathToFileURL(file).href)).default,
            protocol = new Protocol(cfg.base, { codecs }),
            schema = protocol.byName.get('CSProtoActivitySync').rsp,
            value = { activitys: [{ id: 15001, data: { activity_follow: { claimed_types: [] } } }] }
        assert(protocol.staticCodecs > 0)
        protocol.prepare([schema])
        const bytes = protocol.encode(schema, value)
        assert.deepEqual(bytes, reflection.encode(schema, value))
        assert.deepEqual(
            nested(protocol, schema, bytes, ['activitys', 'data', 'activity_follow']).map(nativeClaimedTypes),
            [[]],
        )
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file)
        fs.rmdirSync(dir)
    }
})
