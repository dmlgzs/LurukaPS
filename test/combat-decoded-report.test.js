import test from 'node:test'
import assert from 'node:assert/strict'
import { Protocol } from '../src/protocol.js'
import { configuration } from '../src/config.js'
import { expandBattleReport, u64 } from '../src/combat-state.js'
import { acceptedHurtNotification, hurtDictionary } from '../src/combat-hurt-notifications.js'

test('10706 preserves full hit identities and relative verification time in a packet-local dictionary', () => {
    const p = new Protocol(configuration().base),
        type = p.byId.get(10706).rsp
    const hero = '360421154317214194',
        enemy = '216172794998685701',
        element = '6385297171678366595'
    const source = {
        uint64_dic: ['123', hero, '88', element, '307041', enemy, hero, '18446744073709551615'],
        base_time: '1797680064410',
        battle_info: [
            {
                hurt_info: {
                    from_id: '6',
                    tar_id: '2',
                    skill_id: 5,
                    element_uniqueId: '4',
                    dmg_inc_id: 180,
                    verify_info: { related_index: '8', op_time: '40', battle_index: '12' },
                },
            },
            { hurt_info: { from_id: '0', tar_id: '7', skill_id: 0, dmg_inc_id: 181 } },
        ],
    }
    const before = structuredClone(source),
        expanded = expandBattleReport(source)
    const rows = source.battle_info.map(({ hurt_info: h }, i) => ({
        hurt_info: acceptedHurtNotification(h, expanded[i].hurt_info, 9455, () => undefined),
    }))
    const packet = { ...source, battle_info: rows, uint64_dic: hurtDictionary(source.uint64_dic, rows) }
    assert.deepEqual(packet.uint64_dic, [enemy, hero, '307041', element, '18446744073709551615'])
    assert.deepEqual(
        expandBattleReport(p.decode(type, p.encode(type, packet))),
        expanded.map(({ hurt_info }) => ({
            hurt_info: { ...hurt_info, cur_hp: 9455, shield_chg: [], shield_cur: [] },
        })),
    )
    assert.deepEqual(source, before)
})

test('battle uint64 normalization keeps full IDs and only narrows bounded packet indices', () => {
    const max = '18446744073709551615'
    for (const id of ['0', '10000000001', '9007199254740993', max]) {
        assert.equal(u64(id), id)
        assert.equal(u64('000' + id), id)
    }
    for (const id of ['', '-1', '0x10', '1.0', '01 ', '18446744073709551616', '0001' + max])
        assert.throws(() => u64(id), /Invalid uint64/)
    const packet = {
        uint64_dic: Array(4096).fill(max),
        battle_info: [{ hurt_info: { from_id: '04096', tar_id: 0, skill_id: 4096 } }],
    }
    const { hurt_info: h } = expandBattleReport(packet)[0]
    assert.deepEqual([h.from_id, h.tar_id, h.skill_id], [max, '0', 4294967295])
    for (const index of ['4097', max]) {
        packet.battle_info[0].hurt_info.from_id = index
        assert.throws(() => expandBattleReport(packet), /dictionary index/)
    }
})

test('battle report buffer reader agrees with protobufjs on signed, unsigned and clipped inputs', () => {
    const p = new Protocol(configuration().base),
        name = p.byId.get(10705).req,
        type = p.type(name)
    const wire = p.encode(name, {
        uint64_dic: ['0', '4294967295', '4294967296', '9007199254740993', '18446744073709551615'],
        battle_info: [
            { hurt_info: { verify_info: { source_id: '-9223372036854775808', op_time: '0' } } },
            {
                element_info: {
                    buff: {
                        entrys: [{ si64_values: ['-9223372036854775808', '-1', '4294967295', '9223372036854775807'] }],
                    },
                    verify_info: { source_id: '9223372036854775807', related_index: '123' },
                },
            },
        ],
    })
    const original = type.toObject(type.decode(wire), {
        longs: String,
        bytes: String,
        defaults: false,
        arrays: true,
        objects: true,
    })
    const decode = type.decode
    let reader
    type.decode = function (input, ...args) {
        reader = input
        return decode.call(this, input, ...args)
    }
    assert.deepEqual(p.decode(name, wire), original)
    assert.equal(reader.buf, wire)
    assert.deepEqual(p.decode(name, Uint8Array.from(wire)), original)
    assert.ok(reader instanceof Uint8Array)
    assert.throws(() => p.decode(name, wire.subarray(0, -1)))
})
test('owned 10705 rows match isolated expansion while compressed hurt data remains available for 10706', () => {
    const protocol = new Protocol(configuration().base),
        name = protocol.byId.get(10705).req,
        request = {
            base_time: '1800000001000',
            uint64_dic: ['72521454800863233', '216172782113984764', '18446744073709551615', '108001062', '10800112'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        buff: { cfg_id: 4, attacker_id: '1', begin_time: '20' },
                        verify_info: { op_time: '10', related_index: '3' },
                    },
                },
                { element_info: { op: 2, tar_id: '2', uniqueId: '3' } },
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        element_uniqueId: '3',
                        skill_id: 5,
                        hp_change: -1,
                        dmg_inc_id: 2147483647,
                    },
                },
                { attr_change: { uuid: '72521454800863233', attrButeInfos: [] } },
            ],
        },
        bytes = protocol.encode(name, request),
        original = protocol.decode(name, bytes),
        owned = protocol.decode(name, bytes),
        expected = expandBattleReport(original),
        expanded = expandBattleReport(owned, true)
    assert.deepEqual(expanded, expected)
    assert.deepEqual(original, protocol.decode(name, bytes))
    assert.equal(expanded[0], owned.battle_info[0])
    assert.equal(expanded[0].element_info.uniqueId, '18446744073709551615')
    assert.deepEqual(owned.battle_info[2], original.battle_info[2])
    assert.equal(expanded[2].hurt_info.from_id, request.uint64_dic[0])
    assert.throws(() => protocol.encode(name, { battle_info: [{ hurt_info: { unexpected: true } }] }), /Unknown field/)
    assert.throws(() => expandBattleReport({ ...original, uint64_dic: [] }, true), /dictionary index/)
})
