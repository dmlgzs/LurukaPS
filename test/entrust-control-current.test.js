import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'

test('current entrust maps live display slots but keeps group control until the whole wave dies', () => {
    const f = materialServerFixture('entrust-group-control')
    const read = (packets, name) => {
        const entry = f.protocol.byName.get(name)
        return packets.filter((p) => p.id === entry.id).map((p) => f.protocol.decode(entry.rsp, p.payload))
    }
    const appears = (packets) => read(packets, 'SCProtoObjAppearNtf').filter((p) => p.agent_type === 4)
    const grants = (packets) => read(packets, 'SCProtoControlChangeByAddNtf')
    const removes = (packets) => read(packets, 'SCProtoControlChangeByDelNtf')
    const check = (packets, objectId, living) => {
        const slots = appears(packets),
            control = grants(packets)
        assert.deepEqual(slots.map((p) => p.agent_uid).sort(), living.map((e) => e.uuid).sort())
        for (const p of slots) {
            const data = p.obj.obj_data[0],
                uid = BigInt(data.cli_battle_data.unit_id)
            assert.equal(p.obj.obj_id, objectId)
            assert.equal(p.obj.obj_type, Number(uid >> 56n))
            assert.equal(p.obj.obj_id, Number(uid & 0xffffffffn))
            assert.equal(data.obj_index, Number((uid >> 32n) & 0xffffffn))
        }
        assert.equal(control.length, 1, 'one grant refreshes the entire group, not each individual AI repeatedly')
        assert.equal(control[0].agent_uid, slots[0].agent_uid)
        assert.equal(control[0].cli_data.uuid, slots[0].agent_uid)
    }
    try {
        // Local capture20261208004323: dungeon3680/material10201, no target clear seeded.
        f.begin(10201)
        const stages = f.catalog.stages(10201, 'material'),
            [first, second] = stages.filter((s) => s.type === 50),
            started = f.interact(stages[0].row.id)
        check(started, first.row.id, f.living(first.row.id))
        const enemy = f.living(first.row.id)[0],
            hero = f.state().player.heros_info.heros.find((h) => h.type === 1 && !h.trail).guid
        const died = f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [hero, enemy.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.hp } }],
        })
        assert.equal(f.state().combat.entities[enemy.uuid].hp, 0)
        assert.equal(f.run().stage_index, first.index)
        // ServerMap.RemoveControlObjID removes a group key, so deleting one
        // dead slot's control here would turn all remaining actors into proxies.
        assert.equal(removes(died).length, 0)
        assert.equal(read(died, 'SCProtoObjDisappearNtf').length, 0)
        f.login()
        const resumed = f.call('MultiCampaignPlayerLoadFinish')
        check(resumed, first.row.id, f.living(first.row.id))
        assert(!appears(resumed).some((p) => p.agent_uid === enemy.uuid))
        const next = f.hurt(first.row.id)
        assert(removes(next).length > 0, 'control is released only at the completed wave boundary')
        check(next, second.row.id, f.living(second.row.id))
        assert.equal(f.run().battle_complete ?? false, false)
        f.hurt(second.row.id)
        assert.equal(f.run().battle_complete, true)
    } finally {
        f.close()
    }
})
