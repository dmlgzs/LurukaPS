import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('indexed summon replacement clears only the previous slot and replays its original receipt', () => {
    const f = petModelFixture('summon-index')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101014] })
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const hero = f.state().player.heros_info.heros.find((h) => h.conf_id === 101014)
        const entry = f.protocol.byName.get('SCProtoCreateSummon')
        function create(battle_index, index) {
            const packets = f.call('CreateSummon', {
                unit_id: hero.guid,
                summon_info: { summon_type: 2, config_id: 480141, skill_id: 10101412, lv: 1, unit_id: '0', index },
                verify_info: { battle_index },
            })
            return f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload)
        }
        const first = create('101', 7),
            second = create('102', 7)
        assert.equal(first.index, 7)
        assert.equal(second.override_unit_id, first.unit_id)
        assert.deepEqual(create('102', 7), second)
        assert.throws(() => create('102', 8), /Summon index reused/)
        const summons = f.state().combat.summons
        assert.equal(summons[first.unit_id].info.index, 0)
        assert.equal(summons[second.unit_id].info.index, 7)
        const legacy = create('103')
        assert.equal(legacy.index, undefined)
        assert.equal(legacy.override_unit_id, undefined)
    } finally {
        f.store.close()
    }
})

test('registered temporary actor presentations relay read-only, reject stale or damaged receipts and discard removed targets', () => {
    const f = petModelFixture('summon-presentation-current'),
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    let sequence = 0
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101014] })
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 101014),
            item = f.tables.find('battlefield_item', 480141)
        assert(item.modelParam && item.skillList.includes('48014103'))
        const spawn = () => {
                const packets = f.call('CreateSummon', {
                        unit_id: hero.guid,
                        summon_info: { summon_type: 2, config_id: item.id, skill_id: 10101412, lv: 1, unit_id: '0' },
                        verify_info: { battle_index: String((BigInt(f.session.id) << 32n) | BigInt(++sequence)) },
                    }),
                    entry = f.protocol.byName.get('SCProtoCreateSummon'),
                    packet = packets.find((p) => p.id === entry.id)
                assert(packet)
                const id = f.protocol.decode(entry.rsp, packet.payload).unit_id
                assert.equal(BigInt(id) >> 56n, 17n)
                return id
            },
            first = spawn(),
            notice = (unit_id) => ({ unit_id, eventType: 4, intValue1: 48014103, intValue2: 1 }),
            request = {
                dispatch_event_msg: [notice(first)],
                dissolve_entity_msg: [{ unit_id: first, time: 100, isShow: false }],
            },
            before = structuredClone(state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            packets = f.call('PresentationMsgs', request),
            schema = f.protocol.byId.get(11222).rsp
        assert.equal(packets.length, 1)
        assert.equal(packets[0].id, 11222)
        assert.deepEqual(packets[0].audience, { kind: 'map', map: 100, sender: f.session.id })
        assert.deepEqual(f.protocol.decode(schema, packets[0].payload).dispatch_event_msg, request.dispatch_event_msg)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const unknown = String(BigInt(first) + (100n << 32n)),
            foreign = String(BigInt(first) + 1n)
        for (const id of [unknown, foreign])
            assert.throws(
                () =>
                    f.call('PresentationMsgs', {
                        dispatch_event_msg: [notice(first), notice(id)],
                    }),
                (error) => error.code === ErrorCode.IllegalTarget,
            )
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)

        // A locally allocated independent carrier can have no damage creator.
        // Its own accepted creation receipt still authorizes visual updates.
        const carrier = String((17n << 56n) | (0x12345n << 32n) | BigInt(f.session.id))
        f.call('CreateSummon', {
            unit_id: '0',
            summon_info: { summon_type: 3, config_id: 0, skill_id: 10101413, lv: 1, unit_id: carrier },
            verify_info: { battle_index: String((BigInt(f.session.id) << 32n) | BigInt(++sequence)) },
        })
        assert.equal(state().combat.summons[carrier].owner_id, '0')
        const carrierPackets = f.call('PresentationMsgs', {
            dispatch_event_msg: [{ ...notice(carrier), intValue1: 10101413 }],
        })
        assert.equal(carrierPackets.length, 1)
        assert.equal(f.protocol.decode(schema, carrierPackets[0].payload).dispatch_event_msg[0].unit_id, carrier)

        const currentConnection = state().combat.summonSession
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonSession = 'retired-fixture-connection'
        })
        assert.throws(
            () => f.call('PresentationMsgs', request),
            (e) => e.code === ErrorCode.IllegalTarget,
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonSession = currentConnection
        })
        const key = state().combat.summons[first].request_key
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonRequests[key].config_id = item.id + 1
        })
        assert.throws(
            () => f.call('PresentationMsgs', request),
            (e) => e.code === ErrorCode.GameConfig,
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonRequests[key].config_id = item.id
        })
        const checkpoint = structuredClone(state()),
            persisted = sql(),
            borrowed = f.store.pending.get(f.session.id)
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema) {
                intercepted = true
                throw Error('summon-presentation-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('PresentationMsgs', request), /summon-presentation-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), checkpoint)
        assert.deepEqual(sql(), persisted)
        assert.strictEqual(f.store.pending.get(f.session.id), borrowed)

        f.call('RemoveSummon', { unit_id: first })
        assert.equal(state().combat.summons[first], undefined)
        assert.equal(state().combat.summonRequests[key].removed, true)
        const afterRemove = structuredClone(state()),
            removedDisk = sql()
        assert.deepEqual(
            f.call('PresentationMsgs', request),
            [],
            'queued visuals cannot resurrect or relay a removed actor',
        )
        assert.deepEqual(state(), afterRemove)
        assert.deepEqual(sql(), removedDisk)
        const second = spawn(),
            mixed = f.call('PresentationMsgs', { dispatch_event_msg: [notice(first), notice(second)] })
        assert.equal(mixed.length, 1)
        assert.deepEqual(f.protocol.decode(schema, mixed[0].payload).dispatch_event_msg, [notice(second)])
        const relog = {}
        f.call('EnterGame', { open_id: f.name }, relog)
        assert.throws(
            () => f.call('PresentationMsgs', { dispatch_event_msg: [notice(second)] }, relog),
            (error) => error.code === ErrorCode.IllegalTarget,
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
