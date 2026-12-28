import test from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { SyncPlan } from '../src/sync-plan.js'
import { optimizeSyncPackets, finishPreparedSync } from '../src/sync-delta.js'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { grantRewards } from '../src/rewards.js'

const protocol = new Protocol(configuration().base),
    entry = protocol.byName.get('CSProtoHeroAttrInfoSync'),
    value = (hp) => ({
        heros: [
            {
                hero_guid: '18446744073709551614',
                hero_conf_id: 101001,
                type: 1,
                modules: [
                    {
                        module_type: 0,
                        sub_modules: [
                            {
                                sub_module_id: 0,
                                attrs: {
                                    attrs: [
                                        { attr_id: 5, attr_val: String(hp) },
                                        { attr_id: 201, attr_val: '-1' },
                                    ],
                                },
                                skills: { skills: [] },
                            },
                        ],
                    },
                ],
            },
        ],
    }),
    raw = (data) => ({ id: entry.id, payload: protocol.encode(entry.rsp, data) }),
    seed = () => {
        const session = { id: 1 }
        optimizeSyncPackets(protocol, session, [raw(value(100))], 'CSProtoUpgradeOrnament')
        return session
    }

test('deferred request packets preserve bytes, floats, maps and uint64 values and detach their inputs', () => {
    const type = new protobuf.Type('RequestPreparedSnapshot')
        .add(new protobuf.Field('amount', 1, 'uint64'))
        .add(new protobuf.Field('ratio', 2, 'float'))
        .add(new protobuf.Field('raw', 3, 'bytes'))
        .add(new protobuf.MapField('values', 4, 'string', 'double'))
        .add(new protobuf.Field('labels', 5, 'string', 'repeated'))
    protocol.root.lookup('cs').add(type)
    protocol.root.resolveAll()
    const entry = { id: 65000, name: 'PreparedSnapshotTest', rsp: 'RequestPreparedSnapshot' }
    protocol.byId.set(entry.id, entry)
    const input = {
            amount: '18446744073709551615',
            ratio: 0.1,
            raw: Buffer.from([1, 2, 3]),
            values: { a: 1.123456789, b: -3.25 },
            labels: ['original'],
        },
        expected = protocol.encode(entry.rsp, input),
        plan = new SyncPlan(protocol, { id: 1 }, { deferAll: true }),
        packet = plan.packet(entry, input)
    input.raw[0] = 99
    input.values.a = 300
    input.labels.push('later')
    input.amount = '1'
    assert.deepEqual(plan.finish([packet], 'CSProtoUpgradeOrnament')[0].payload, expected)
    assert.equal(
        plan.packet({ ...entry, name: 'CSProtoSyncPlayerData' }, input),
        null,
        'schemas needing wire quantization keep the established encode/decode delta path',
    )
})

test('sync plans validate and detach at creation, encode only sent deltas, and publish after commit', () => {
    const session = seed(),
        before = session.syncCache,
        baseline = { id: 1, syncCache: before },
        source = value(101),
        expected = optimizeSyncPackets(protocol, baseline, [raw(source), raw(source)], 'CSProtoUpgradeOrnament'),
        plan = new SyncPlan(protocol, session),
        type = protocol.type(entry.rsp),
        encode = protocol.encode,
        decode = protocol.decode
    let encodes = 0,
        decodes = 0
    // Only a call without a conversion produces bytes for the client.
    protocol.encode = function (name, value, prepare) {
        if (name === entry.rsp && !prepare) encodes++
        return encode.call(this, name, value, prepare)
    }
    protocol.decode = function (name, ...args) {
        if (name === entry.rsp) decodes++
        return decode.call(this, name, ...args)
    }
    try {
        const first = plan.packet(entry, source, {}),
            second = plan.packet(entry, source, {})
        assert(first && second, 'current integer attribute schema supports exact snapshots')
        source.heros[0].modules[0].sub_modules[0].attrs.attrs[0].attr_val = '999'
        assert.equal(encodes, 0)
        const packets = plan.finish([first, second], 'CSProtoUpgradeOrnament')
        assert.equal(encodes, 1, 'full unchanged candidates are not encoded during a spread')
        assert.equal(decodes, 0)
        assert.equal(session.syncCache, before, 'private staged cache is not live before SQL succeeds')
        assert.deepEqual(
            packets.map((p) => p.payload),
            expected.map((p) => p.payload),
        )
        assert.equal(finishPreparedSync(protocol, session, packets, true), packets)
        assert.deepEqual(session.syncCache, baseline.syncCache)
        assert.equal(encodes, 1, 'post-commit publication does no repeated encoding')
    } finally {
        protocol.encode = encode
        protocol.decode = decode
    }
})

test('discarded sync plans retain the old cache; invalidations rebase original snapshots and recovery forces full rows', () => {
    const session = seed(),
        before = session.syncCache,
        plan = new SyncPlan(protocol, session),
        packet = plan.packet(entry, value(101), {}),
        discarded = plan.finish([packet], 'CSProtoUpgradeOrnament')
    assert.equal(session.syncCache, before)
    assert.notEqual(discarded, undefined)
    const next = new SyncPlan(protocol, session),
        originals = [next.packet(entry, value(102), {})],
        staged = next.finish(originals, 'CSProtoUpgradeOrnament')
    session.syncCache = new Map()
    const rebased = finishPreparedSync(protocol, session, staged, true)
    assert.equal(
        protocol.decode(entry.rsp, rebased[0].payload).heros[0].modules[0].sub_modules[0].attrs.attrs[0].attr_val,
        '102',
    )
    const recovery = new SyncPlan(protocol, session),
        full = recovery.packet(entry, value(102), {}),
        restored = recovery.finish([full], 'CSProtoTrialGroupChange')
    assert.equal(restored.length, 1)
    assert.deepEqual(restored[0].payload, raw(value(102)).payload)
    finishPreparedSync(protocol, session, restored, true)
})

test('sync planning preserves unknown-field and codec failures and uses legacy schemas for unsafe or peer data', () => {
    const session = seed(),
        before = session.syncCache,
        plan = new SyncPlan(protocol, session),
        invalid = value(100)
    invalid.heros[0].modules[0].sub_modules[0].attrs.attrs[0].not_a_field = 1
    assert.throws(() => plan.packet(entry, invalid, {}), /Unknown field/)
    assert.equal(session.syncCache, before)
    assert.equal(plan.packet(entry, value(100), { recipient: 2 }), null)
    assert.equal(plan.packet(entry, value(100), { audience: 'world' }), null)
    assert.equal(
        plan.packet(protocol.byName.get('CSProtoSyncPlayerData'), {}, {}),
        null,
        'mixed string/float schemas retain original wire conversion',
    )
    const encode = protocol.encode
    protocol.encode = function (name, ...args) {
        if (name === entry.rsp) throw Error('creation-codec')
        return encode.call(this, name, ...args)
    }
    try {
        assert.throws(() => plan.packet(entry, value(100), {}), /creation-codec/)
    } finally {
        protocol.encode = encode
    }
})

test(
    '6021 stages sync inside its durable transaction and rolls the cache back on SQL failure',
    { timeout: 60000 },
    () => {
        const f = ornamentFixture('ornament-sync-plan', { layoutVersion: 5 })
        let decode
        try {
            const item = f.state().ornaments[0],
                hero = f.state().player.heros_info.heros[0]
            f.call('MoveOrnament', { hero_id: hero.guid, ornament_guid: item.guid })
            const fund = () =>
                f.store.transact(f.session.id, 0, (state) =>
                    grantRewards(
                        f.tables,
                        state,
                        nextOrnamentLevel(
                            f.tables,
                            state.ornaments.find((row) => row.guid === item.guid),
                        ).costs,
                    ),
                )
            fund()
            let decodes = 0
            decode = f.protocol.decode
            f.protocol.decode = function (name, ...args) {
                if (name === entry.rsp) decodes++
                return decode.call(this, name, ...args)
            }
            const packets = f.call('UpgradeOrnament', { u32: item.guid })
            assert.equal(decodes, 0, 'normal dispatch does not decode its own attribute notification')
            assert(packets.some((p) => p.id === 6021))
            assert.equal(f.state().ornaments.find((r) => r.guid === item.guid).lv, item.lv + 1)
            fund()
            const before = f.state(),
                cache = f.session.syncCache
            f.store.db.exec(
                "CREATE TEMP TRIGGER fail_plan BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'sync-plan-sql'); END",
            )
            try {
                assert.throws(() => f.call('UpgradeOrnament', { u32: item.guid }), /sync-plan-sql/)
            } finally {
                f.store.db.exec('DROP TRIGGER fail_plan')
            }
            assert.equal(f.session.syncCache, cache)
            assert.deepEqual(f.state(), before)
            f.call('UpgradeOrnament', { u32: item.guid })
            assert.equal(f.state().ornaments.find((r) => r.guid === item.guid).lv, item.lv + 2)
        } finally {
            if (decode) f.protocol.decode = decode
            f.store.close()
        }
    },
)
