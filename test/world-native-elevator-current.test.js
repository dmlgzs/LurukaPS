import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { ErrorCode } from '../src/error-codes.js'
import { upgradeInventory } from '../src/inventory.js'
import { registerWorldElevator } from '../src/handlers/world-elevator.js'

const id = 2610014,
    key = '100:' + id,
    repair = { obj_id: id, repair_id: 10118 },
    request = { obj_id: id, floor: 2 }

function fixture(name, file = ':memory:') {
    const f = petModelFixture(name, file),
        location = new WorldObjectCatalog(f.tables).object(100, id)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = f.tables
            .get('task')
            .filter((r) => r.type === 1)
            .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
        s.world.map_id = 100
        s.world.point_id = 10051
        s.world.area_id = 100003
        s.world.pos = location.pos
        s.player.sbag_infos.items = [
            { itemid: 300000, itemnum: 20 },
            { itemid: 301000, itemnum: 20 },
        ]
        upgradeInventory(s)
    })
    const call = (name, req, session) =>
        f.call(name, req, session).map((p) => ({
            ...p,
            data: f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        }))
    return { ...f, call, location }
}

test('actual repaired world elevator accepts logged9138, syncs before reply and retains floor through repair retry and login', () => {
    const f = fixture('native-world-elevator-repair')
    try {
        assert.equal(f.location.spawner.objectType, 19)
        assert.equal(f.location.row.blueprint || f.location.spawner.blueprint, 0)
        assert.match(f.location.row.expandParams, /elevator_floor_2#/)
        f.call('WorldCommonRepair', repair)
        const repaired = f.state(),
            receipt = structuredClone(repaired.worldObjects[key].claims.repair)
        assert.deepEqual(
            repaired.player.sbag_infos.items.map((x) => x.itemnum),
            [10, 10],
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects[key].state_data.children = [{ step: 3, complete: false }]
        })
        const packets = f.call('WorldMapTakeElevator', request),
            sync = packets.find((p) => p.id === 9103),
            reply = packets.find((p) => p.id === 9138)
        assert(sync && reply)
        assert(packets.indexOf(sync) < packets.indexOf(reply))
        for (const obj of [sync.data.map_info.objs[0], reply.data.obj]) {
            assert.equal(obj.obj_id, id)
            assert.equal(obj.state_data.step, 2)
            assert.equal(obj.active, true)
            assert.equal(obj.complete, true)
            assert.equal(obj.state_data.complete, true)
            assert.equal(obj.state_data.children[0].step, 3)
            assert(!Object.hasOwn(obj, 'claims'))
        }
        assert.deepEqual(f.state().player, repaired.player, 'moving must not spend materials or grant rewards')
        assert.deepEqual(f.state().world, repaired.world, 'the elevator moves locally, without server teleportation')
        const saved = structuredClone(f.state().worldObjects[key])
        assert(!f.call('WorldMapTakeElevator', request).some((p) => p.id === 9103))
        assert.deepEqual(f.state().worldObjects[key], saved)
        const retried = f.call('WorldCommonRepair', repair).find((p) => p.id === 9139)
        assert.equal(retried.data.obj.state_data.step, 2)
        assert.deepEqual(retried.data.rewards.rewards, [])
        assert.deepEqual(f.state().worldObjects[key], saved)
        const reconnected = {}
        f.call('EnterGame', { open_id: f.name }, reconnected)
        const entered = f.call('EnterWorldMap', { map_id: 100 }, reconnected),
            obj = entered.find((p) => p.id === 9103).data.map_info.objs.find((o) => o.obj_id === id)
        assert.equal(obj.state_data.step, 2)
        assert.deepEqual(f.state().worldObjects[key], saved)
        assert.deepEqual(f.state().worldObjects[key].claims.repair, receipt)
        assert.deepEqual(f.state().player.sbag_infos.items, repaired.player.sbag_infos.items)
        assert.equal(
            f.call('WorldMapTakeElevator', { obj_id: id, floor: 1 }, reconnected).find((p) => p.id === 9138).data.obj
                .state_data.step,
            1,
        )
    } finally {
        f.store.close()
    }
})

test('repaired elevator already saved on floor2 is not reset to floor1 by login migration', () => {
    const f = fixture('native-world-elevator-saved-floor')
    try {
        f.call('WorldCommonRepair', repair)
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects[key].state_data.step = 2
        })
        const saved = structuredClone(f.state().worldObjects[key])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(f.state().worldObjects[key], saved)
    } finally {
        f.store.close()
    }
})

test('native elevator validates repair, floor and map atomically and rolls back a failed response encoding', () => {
    const f = fixture('native-world-elevator-atomic'),
        packet = f.game.packet
    try {
        assert.throws(() => f.call('WorldMapTakeElevator', request))
        f.call('WorldCommonRepair', repair)
        for (const bad of [
            { ...request, floor: 0 },
            { ...request, floor: 3 },
            { ...request, floor: 0xffff },
            { ...request, obj_id: 99999999 },
        ]) {
            const before = f.state()
            assert.throws(
                () => f.call('WorldMapTakeElevator', bad),
                (e) => e.code === ErrorCode.InvalidArgument,
            )
            assert.deepEqual(f.state(), before)
        }
        f.game.packet = function (name, ...args) {
            if (name === 'CSProtoWorldMapTakeElevator' || name === 9138)
                throw Error('elevator response encoding failed')
            return packet.call(this, name, ...args)
        }
        const before = f.state()
        assert.throws(() => f.call('WorldMapTakeElevator', request), /elevator response encoding failed/)
        assert.deepEqual(f.state(), before)
        f.game.packet = packet
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 102
        })
        const wrongMap = f.state()
        assert.throws(() => f.call('WorldMapTakeElevator', request))
        assert.deepEqual(f.state(), wrongMap)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})

test('all seven current overworld elevators use their configured floors, including previously failing2610018', () => {
    const f = fixture('native-world-elevator-overworld')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.player.sbag_infos.items.forEach((item) => {
                item.itemnum = 100
            })
        })
        // Reconcile the progressed fixture's system unlocks before checking
        // that travel itself preserves player data (the first site needs no repair).
        f.call('WorldCommonRepair', repair)
        const rows = f.tables
            .get('worldmap_100')
            .filter((r) => f.tables.find('world_spawner', r.spawnerId)?.objectType === 19)
        assert.equal(rows.length, 7)
        for (const row of rows) {
            const recipe = f.tables.get('common_world_repair').find((r) => r.cityId === 100 && r.worldmapId === row.id)
            if (recipe) f.call('WorldCommonRepair', { obj_id: row.id, repair_id: recipe.id })
            const player = structuredClone(f.state().player)
            const reply = f.call('WorldMapTakeElevator', { obj_id: row.id, floor: 2 }).find((p) => p.id === 9138)
            assert.equal(reply.data.obj.state_data.step, 2)
            assert.deepEqual(f.state().player, player)
        }
        assert.deepEqual(
            f.state().player.sbag_infos.items.map((x) => x.itemnum),
            [40, 40],
        )
    } finally {
        f.store.close()
    }
})

test('missing or malformed elevator positions do not authorize a travel step or write state', () => {
    for (const expandParams of [
        '',
        'elevator_floor_2#1,2,3|elevator_floor_2#4,5,6',
        'elevator_floor_2#1,NaN,3',
        'elevator_floor_2#1,,3',
        'elevator_floor_2#1,2',
        'elevator_floor_bad#1,2,3',
    ]) {
        const rows = {
                worldmap_100: [{ id, cityId: 100, spawnerId: 1, position: '1|2|3', expandParams }],
                world_spawner: [{ id: 1, objectType: 19 }],
            },
            tables = {
                get: (name) => rows[name] ?? [],
                find: (name, id) => (rows[name] ?? []).find((r) => r.id === id),
            }
        let handler
        registerWorldElevator((name, fn) => {
            handler = fn
        }, tables)
        const c = { state: { world: { map_id: 100 }, worldObjects: {} } }
        assert.throws(
            () => handler(c, request),
            (e) => e.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(c.state.worldObjects, {})
    }
})

test('native elevator floor and repair receipt survive closing and reopening SQLite', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-elevator-')),
        file = path.join(dir, 'save.sqlite'),
        name = 'native-elevator-sqlite'
    let f
    try {
        f = fixture(name, file)
        f.call('WorldCommonRepair', repair)
        f.call('WorldMapTakeElevator', request)
        const saved = structuredClone(f.state().worldObjects[key]),
            player = structuredClone(f.state().player)
        f.store.close()
        f = petModelFixture(name, file)
        assert.deepEqual(f.state().worldObjects[key], saved)
        assert.deepEqual(f.state().player.sbag_infos.items, player.sbag_infos.items)
        const packet = f.call('WorldMapTakeElevator', { obj_id: id, floor: 1 }).find((p) => p.id === 9138)
        assert.equal(f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).obj.state_data.step, 1)
        assert.deepEqual(f.state().worldObjects[key].claims.repair, saved.claims.repair)
    } finally {
        f?.store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
