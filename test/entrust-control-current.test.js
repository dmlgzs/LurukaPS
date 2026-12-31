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
        const modes = read(packets, 'CSProtoSceneModeChange')
        assert.deepEqual(
            modes.map((m) => m.mode),
            [7],
        )
        const modeIndex = packets.findIndex((p) => p.id === 11055),
            appearIndex = packets.findIndex((p) => p.id === 11063)
        assert(modeIndex < appearIndex, 'mode must be known before the first enemy appears')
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
            assert.equal(p.obj.obj_index, data.obj_index)
            assert.deepEqual(p.obj.cli_battle_data, data.cli_battle_data)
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
        const hit = {
            base_time: '1800000000001',
            uint64_dic: [hero, enemy.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -enemy.hp } }],
        }
        const died = f.call('BattleInfoReduce', hit)
        const sync = read(died, 'CSProtoWorldMapSync')
        assert.deepEqual(
            sync.map((p) => p.cmd),
            [4],
        )
        assert.deepEqual(
            sync[0].map_info.objs.map((o) => o.obj_id),
            [first.row.id],
        )
        const delta = sync[0].map_info.objs[0].expand_data.battle_group,
            remaining = f
                .living(first.row.id)
                .map((e) => e.slot)
                .sort((a, b) => a - b)
        assert.equal(remaining.length, 7)
        assert.deepEqual(delta.world_indexes, remaining)
        assert.equal(delta.monsters.length, 8)
        assert.equal(delta.monsters[enemy.slot].id, enemy.config_id)
        assert(remaining.every((i) => !delta.monsters[i].id))
        const stored = f.state().worldObjects[`${f.run().map_id}:${first.row.id}`].expand_data.battle_group
        assert.deepEqual(stored.world_indexes, remaining)
        assert.equal(stored.monsters[enemy.slot].hp, 0)
        assert.deepEqual(f.run().scene_objects.find((o) => o.obj_id === first.row.id).expand_data.battle_group, stored)
        assert.deepEqual(read(f.call('BattleInfoReduce', hit), 'CSProtoWorldMapSync'), [])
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
        assert.equal(removes(next).length, 0, 'wave completion must allow the last dying slots to finish')
        assert.equal(read(next, 'SCProtoObjDisappearNtf').length, 0)
        check(next, second.row.id, f.living(second.row.id))
        assert.equal(f.run().battle_complete ?? false, false)
        const firstGroup = f.state().worldObjects[`${f.run().map_id}:${first.row.id}`].expand_data.battle_group,
            projected = read(next, 'CSProtoWorldMapSync')
                .flatMap((p) => p.map_info?.objs ?? [])
                .find((o) => o.obj_id === first.row.id)
        assert(firstGroup.monsters.every((m) => m.hp === 0))
        assert.deepEqual(firstGroup.world_indexes, [], 'authoritative live slots stay empty')
        assert.deepEqual(
            projected.expand_data.battle_group.world_indexes,
            firstGroup.monsters.map((_, slot) => slot).filter((slot) => slot !== enemy.slot),
        )
        const duration = Math.max(
            ...firstGroup.monsters.map((m) =>
                Math.ceil(f.tables.find('unit', f.tables.find('enemy', m.id).unitId).corpseTime * 1000),
            ),
        )
        assert.equal(duration, 3350, 'current unit configuration explains the official capture delay')
        f.advanceMs(duration - 1)
        assert.equal(removes(f.tick()).length, 0, 'do not round a fractional lifetime down to whole seconds')
        f.advanceMs(1)
        const pending = structuredClone(f.run().corpse_cleanup),
            encode = f.protocol.encode,
            disappearType = f.protocol.byName.get('SCProtoObjDisappearNtf').rsp
        f.protocol.encode = function (name, data) {
            if (name === disappearType) throw Error('corpse-cleanup-codec')
            return encode.call(this, name, data)
        }
        try {
            assert.throws(() => f.tick(), /corpse-cleanup-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.run().corpse_cleanup, pending, 'failed cleanup must retain its deadline for retry')
        const cleaned = f.tick()
        assert.deepEqual(
            read(cleaned, 'SCProtoObjDisappearNtf')
                .map((p) => p.agent_uid)
                .sort(),
            firstGroup.monsters.map((m) => m.uid).sort(),
        )
        assert.equal(removes(cleaned).length, firstGroup.monsters.length)
        assert.equal(read(f.tick(), 'SCProtoObjDisappearNtf').length, 0, 'cleanup is consumed once')
        f.hurt(second.row.id)
        assert.equal(f.run().battle_complete, true)
        f.call('MultiCampaignRestart')
        f.advanceMs(duration)
        assert.equal(read(f.tick(), 'SCProtoObjDisappearNtf').length, 0, 'an old run cannot delete a retried wave')
    } finally {
        f.close()
    }
})
