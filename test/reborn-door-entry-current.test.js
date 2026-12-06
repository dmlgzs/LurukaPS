import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { createRebornDoorRuntime } from '../src/reborn-door-runtime.js'
import policy from '../configs/reborn-door-policy.json' with { type: 'json' }
import { enemyDefinition } from '../src/enemy-state.js'
import { ErrorCode } from '../src/error-codes.js'

test('isolated reborn candidate9100 entry projects active physical doors and an authoritative dynamic53 roster then retires it on return', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        runtime = createRebornDoorRuntime(tables, { ...policy, enabled: true }, { candidate: true }),
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0, rebornDoorRuntime: runtime })
    let sequence = 0
    const call = (name, data = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: ++sequence,
                payload: entry.req ? protocol.encode(entry.req, data) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        decode = (packets, name) => {
            const entry = protocol.byName.get(name),
                packet = packets.find((row) => row.id === entry.id)
            assert(packet, name)
            return protocol.decode(entry.rsp, packet.payload)
        },
        point = (raw) =>
            Object.fromEntries(
                String(raw)
                    .split('|')
                    .map((value, i) => [['x', 'y', 'z'][i], Math.round(Number(value) * 100)]),
            )
    try {
        call('EnterGame', { open_id: 'reborn-door-entry' })
        store.transact(session.id, 0, (saved) => {
            // Independent overworld checkpoint; no full chapter replay or
            // claim that this synthetic prerequisite verifies main quests.
            saved.tasks = []
            saved.taskRecords = tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1 }))
        })
        const outside = call('EnterWorldMap', { map_id: 100, point_id: 10045 }),
            marks = decode(outside, 'CSProtoWorldMapMarkListSync'),
            selection =
                runtime.engine.active(state()) ??
                Object.values(state().rebornDoors.cycles[state().rebornDoors.current].doors)[0],
            selected = selection.door ?? selection,
            portal = runtime.engine.model().portals.get(selected.portalKey)
        assert.equal(marks.active_door_scene.length, portal.group.rebornQuantity)
        assert(
            decode(outside, 'CSProtoWorldMapSync').map_info.objs.some(
                (row) => row.obj_id === portal.row.id && row.complete === true && row.active === true,
            ),
        )
        const doorGuid = ((26n << 56n) | BigInt(portal.row.id)).toString()
        assert.equal(
            decode(call('TryCreateWorldObj', { objs: [doorGuid] }), 'SCProtoObjAppearNtf').obj.obj_type,
            26,
            'An activation is not hidden as an ordinary completed puzzle',
        )
        const before = state()
        assert.throws(
            () => call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id }),
            (error) => error.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(state(), before)
        store.transact(session.id, 0, (saved) => {
            saved.world.pos = point(portal.row.position)
        })
        const entered = call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id }),
            current = runtime.engine.active(state()),
            map = decode(entered, 'CSProtoWorldMapSync'),
            container = map.map_info.objs.find((row) => row.obj_id === current.identity.objectId),
            monster = container.expand_data.battle_group.monsters[0]
        assert.equal(container.expand_data.dynamic_obj.source_type, 3)
        assert.equal(container.expand_data.dynamic_obj.spawner_id, current.door.spawnerId)
        assert.equal(container.expand_data.dynamic_obj.expand_id, current.door.groupId)
        assert.equal(monster.enemy_pack, current.door.packIds[0])
        assert(monster.hp > 0 && monster.level > 1)
        assert.equal(enemyDefinition(tables, state(), monster.uid).pack_id, monster.enemy_pack)
        assert.equal(decode(call('TryCreateWorldObj', { objs: [monster.uid] }), 'SCProtoObjAppearNtf').obj.obj_type, 3)
        const wrongClass = ((26n << 56n) | BigInt(current.identity.objectId)).toString()
        assert.throws(
            () => call('TryCreateWorldObj', { objs: [wrongClass] }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        store.transact(session.id, 0, (saved) => {
            saved.world.pos = point(portal.exitObject.position)
        })
        call('EnterWorldMap', { map_id: portal.exit.cityId, point_id: portal.exit.id })
        assert.equal(state().world.map_id, portal.row.cityId)
        assert.equal(runtime.engine.active(state()), null)
        assert.equal(state().worldObjects[`${portal.entry.cityId}:${current.identity.objectId}`].active, false)
        assert.equal(
            state().worldObjects[`${portal.entry.cityId}:${current.identity.objectId}`].expand_data.battle_group
                .world_indexes.length,
            0,
        )
        assert.equal(state().rebornDoors.cycles[state().rebornDoors.current].doors[portal.key].status, 'available')
    } finally {
        store.close()
    }
})
