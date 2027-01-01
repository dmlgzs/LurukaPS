import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { worldItemServerSpawner } from '../src/world-object-aoi.js'

test('9161 uses the actual world unit class before falling back to basic item type', () => {
    // In-memory projections of the new world_spawner rows. No new map is installed.
    const rows = new Map([
        [171302, 20],
        [171314, 20],
        [6501101, 150],
        [6501105, 153],
        [8001001, 601],
    ])
    const tables = {
        find(name, id) {
            assert.equal(name, 'world_spawner')
            return { id, objectType: rows.get(id), basicType: 2 }
        },
    }
    assert.equal(worldItemServerSpawner(tables, 6501101), false)
    assert.equal(worldItemServerSpawner(tables, 6501105), false)
    assert.equal(worldItemServerSpawner(tables, 171302), true)
    assert.equal(worldItemServerSpawner(tables, 171314), true)
    assert.equal(worldItemServerSpawner(tables, 8001001), true)
})
const guid = (type, id, index = 0) => ((BigInt(type) << 56n) | (BigInt(index) << 32n) | BigInt(id)).toString()
function enter(name) {
    const f = petModelFixture(name)
    f.store.transact(f.session.id, 0, (s) => {
        qualifyCurrentCombatWorld(f.tables, s)
        fundCurrentCombatActors(f.tables, s)
    })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    return { ...f, decode: (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload) }
}

test('9179 releases only issued agents and accepts late or repeated deletion', () => {
    const f = enter('agent-release')
    try {
        const a = guid(26, 100002),
            b = guid(26, 100003)
        f.call('TryCreateWorldObj', { objs: [a, b] })
        const remove = (uids) => f.call('ClientDeleteAgent', { uids })
        const released = remove([a, guid(26, 100004)])
        assert(released.some((p) => p.id === 9179))
        for (const id of [11068, 11066])
            assert.deepEqual(
                released.filter((p) => p.id === id).map((p) => f.decode(p).agent_uid),
                [a],
            )
        assert.equal(f.state().worldObjectAoi.agents[b].active, true)
        assert.equal(f.state().worldObjectAoi.agents[a].active, false)
        assert(!remove([a]).some((p) => [11068, 11066].includes(p.id)))
        assert.throws(() => remove([b, b]), { code: ErrorCode.InvalidArgument })
        assert.equal(f.state().worldObjectAoi.agents[b].active, true)
        f.call('TryDeleteWorldObj', { u64s: [b] })
        assert.equal(f.state().worldObjectAoi.agents[b].active, false)
    } finally {
        f.store.close()
    }
})

test('9161 binds map and playable objects by request context and can release them with 9179', () => {
    const f = enter('agent-item')
    try {
        const create = (fields) =>
            f.call('ClientCreateWorldItem', { cli_seq: 9, map_id: 100, obj_id: 100002, ...fields })
        const bound = (packets, uid, object, play = 0) => {
            const ack = packets.findIndex((p) => p.id === 9161),
                idx = packets.findIndex((p) => p.id === f.protocol.byName.get('SCProtoObjAppearNtf').id)
            assert(ack >= 0 && idx > ack)
            assert.deepEqual(f.decode(packets[ack]), { cli_seq: 9, uid })
            const appearance = f.decode(packets[idx])
            assert.equal(appearance.agent_uid, uid)
            assert.equal(appearance.map_id, 100)
            assert.equal(appearance.obj.obj_id, object)
            assert.equal(appearance.obj.play_id, play)
            assert.equal(appearance.obj.cli_battle_data.unit_id, uid)
            assert.equal(appearance.obj.obj_index, 0)
            assert.deepEqual(appearance.obj.obj_data, [])
        }
        assert.throws(() => create({ map_id: 101 }), { code: ErrorCode.NotInMap })
        assert.throws(() => create({ task_id: 106001 }), { code: ErrorCode.InvalidTarget })
        assert.throws(() => create({ obj_id: 23, play_id: 10039 }), { code: ErrorCode.InvalidTarget })
        const item = guid(26, 100002),
            child = guid(6, 10039, 23)
        bound(create({}), item, 100002)
        f.call('PlayableStart', { u32: 10039 })
        const index = f.tables.indexById('playable_object')
        const key = 10039 * 0x100000000 + 23
        assert.equal(index.get(key).objectId, 23)
        const original = f.tables.get
        f.tables.get = function (name) {
            assert.notEqual(name, 'playable_object', 'a warm index must not rescan all playable items')
            return original.call(this, name)
        }
        try {
            bound(create({ obj_id: 23, play_id: 10039 }), child, 23, 10039)
            assert.throws(() => create({ obj_id: 23, play_id: 0xffffffff }), { code: ErrorCode.InvalidTarget })
        } finally {
            f.tables.get = original
        }
        const removed = f.call('ClientDeleteAgent', { uids: [item, child] })
        assert.deepEqual(
            removed.filter((p) => p.id === 11066).map((p) => f.decode(p).agent_uid),
            [item, child],
        )
    } finally {
        f.store.close()
    }
})

test('9160 keeps a saved special appearance on its own member across repeated 11063 notifications', () => {
    const f = enter('world-agent-look')
    try {
        const obj_id = 4500075
        const group = {
            monsters: [{}, {}],
            world_indexes: [0, 1],
            special_index: 1,
            special_type: 5,
            color: 0,
            colorful: 1001,
        }
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects['100:' + obj_id] = {
                obj_id,
                active: true,
                complete: false,
                expand_data: { battle_group: group },
            }
        })
        const create = (cli_seq) =>
            f
                .call('ClientCreateMonster', { map_id: 100, cli_seq, obj_id })
                .filter((p) => p.id === 11063)
                .map(f.decode)
        const first = create(6)
        assert.equal(first.length, 2)
        const [one, two] = first.map((p) => p.obj.cli_battle_data.mon_base_data)
        assert.equal(one.enemy_group_id, 5176)
        assert.equal(one.special_type ?? 0, 0)
        assert.deepEqual([two.enemy_group_id, two.special_type, two.color, two.colorful], [5176, 5, 0, 1001])
        f.call('ClientDeleteAgent', { uids: first.map((x) => x.agent_uid) })
        assert.deepEqual(
            create(7).map((p) => p.obj.cli_battle_data.mon_base_data),
            [one, two],
        )
        assert.deepEqual(f.state().worldObjects['100:' + obj_id].expand_data.battle_group, group)
    } finally {
        f.store.close()
    }
})
test('9160 creates the declared group once and replies before the indexed 11063 data', () => {
    const f = enter('agent-monsters')
    try {
        const create = (fields = {}) =>
            f.call('ClientCreateMonster', { map_id: 100, cli_seq: 27, obj_id: 4500075, ...fields })
        assert.throws(() => create({ task_id: 106001 }), { code: ErrorCode.InvalidTarget })
        const ids = [guid(3, 4500075), guid(3, 4500075, 1)]
        const packets = create()
        const ack = packets.findIndex((p) => p.id === 9160)
        assert(ack >= 0)
        assert.deepEqual(f.decode(packets[ack]), { cli_seq: 27, uid: ids })
        const appearances = packets.filter((p) => p.id === 11063)
        assert.equal(appearances.length, 2)
        for (const [slot, packet] of appearances.entries()) {
            assert(packets.indexOf(packet) > ack)
            const { map_id, agent_uid, obj } = f.decode(packet)
            assert.equal(map_id, 100)
            assert.equal(agent_uid, ids[slot])
            assert.equal(obj.obj_id, 4500075)
            assert.equal(obj.obj_index, slot)
            assert.equal(obj.cli_battle_data.unit_id, agent_uid)
            assert.equal(obj.cli_battle_data.mon_base_data.enemy_pack, 300111)
        }
        const gen = f.state().combat.enemyActivations[ids[0]].generation
        f.call('ClientDeleteAgent', { uids: ids })
        const again = create({ cli_seq: 28 })
        assert.deepEqual(f.decode(again.find((p) => p.id === 9160)), { cli_seq: 28, uid: ids })
        assert.equal(f.state().combat.enemyActivations[ids[0]].generation, gen)
        const play = { play_id: 11015, play_obj_id: 300414, obj_id: 1 }
        const group = create(play)
        const roster = f.decode(group.find((p) => p.id === 9160)).uid
        assert.equal(roster.length, 3)
        const appeared = group.filter((p) => p.id === 11063).map(f.decode)
        assert.deepEqual(
            appeared.map((m) => m.obj.obj_index),
            [0, 1, 2],
        )
        assert(appeared.every((m) => m.obj.play_id === 11015 && m.obj.obj_id === 1 && m.obj.obj_type === 7))
        assert(appeared.every((m) => m.obj.cli_battle_data.mon_base_data.enemy_group_id === 5359))
        const prior = f.call('WorldObjEnemyInfo', { play_id: 11015, obj_id: 300414 })
        assert.deepEqual(
            f.decode(prior.find((p) => p.id === 9136)).monster_info.monsters.map((m) => m.uuid),
            roster,
        )
    } finally {
        f.store.close()
    }
})
