import test from 'node:test'
import assert from 'node:assert/strict'
import { Protocol } from '../src/protocol.js'
import { configuration } from '../src/config.js'
import { expandBattleReport } from '../src/combat-state.js'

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
