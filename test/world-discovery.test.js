import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)

test('9137 discovers only the current reborn door enemy without changing its encounter or paying rewards', () => {
    const f = petModelFixture('discovery-portal')
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    const read = (frames, name) => {
        const entry = f.protocol.byName.get('CSProto' + name)
        return f.protocol.decode(entry.rsp, frames.find((p) => p.id === entry.id).payload)
    }
    try {
        edit((s) => {
            s.tasks = []
            s.taskRecords = f.tables
                .get('task')
                .filter((t) => t.type === 1)
                .map((t) => ({ task_id: t.id, count: 1, time: 1 }))
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const ledger = f.state().rebornDoors
        const door = Object.values(ledger.cycles[ledger.current].doors)[0]
        const portal = f.game.rebornDoors.engine.model().portals.get(door.portalKey)
        edit((s) => {
            s.world.pos = Object.fromEntries(
                portal.row.position.split('|').map((x, i) => [['x', 'y', 'z'][i], Math.round(Number(x) * 100)]),
            )
        })
        const map = portal.entry.cityId
        f.call('EnterWorldMap', { map_id: map, point_id: portal.entry.id })
        const before = f.state(),
            id = f.game.rebornDoors.engine.active(before).identity.objectId
        const discover = (...u32s) => f.call('WorldObjDiscovery', { u32s })
        assert.equal(id, 10000000)
        assert.throws(() => discover(id, id + 1), /not in current map/)
        assert.deepEqual(f.state().worldDiscoveredObjects, before.worldDiscoveredObjects)
        const frames = discover(id, id)
        assert.deepEqual(read(frames, 'WorldObjDiscovery').u32s, [id])
        assert.deepEqual(read(frames, 'WorldMapMarkListSync').objs, [{ map_id: map, obj_id: id }])
        assert.deepEqual(f.state().rebornDoors, before.rebornDoors)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        assert.equal(
            discover(id).some((p) => p.id === 9126),
            false,
        )
        edit((s) => {
            s.worldObjects[map + ':' + id].claims.rebornDoor.ownerId = 999999
        })
        assert.throws(
            () => discover(id),
            (e) => e.code === ErrorCode.CannotDiscovery,
        )
    } finally {
        f.store.close()
    }
})
test('9137 records the dynamic egg refresh point before 9133 and restores it with 9126 after pickup', () => {
    const f = petModelFixture('discovery-egg')
    const read = (packets, name) => {
        const entry = f.protocol.byName.get('CSProto' + name)
        return f.protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload)
    }
    try {
        // Official 9103, 20261211000513 line 8229.
        const obj_id = 10000477,
            pos = { x: -24952, y: 16983, z: -72151 }
        const dynamic_obj = {
            refresh_pos_id: 150102,
            spawner_id: 550008,
            source_type: 3,
            refresh_id: 1501,
            expand_id: 0,
        }
        const discover = (...u32s) => f.call('WorldObjDiscovery', { u32s })
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = pos
            s.worldObjects['100:' + obj_id] = {
                obj_id,
                active: true,
                complete: false,
                pos,
                expand_data: { dynamic_obj },
            }
        })
        const before = f.state()
        assert.throws(
            () => discover(obj_id),
            (e) => e.code === ErrorCode.CannotDiscovery,
        )
        assert.throws(
            () => discover(150102, 150143),
            (e) => e.code === ErrorCode.CannotDiscovery,
        )
        assert.deepEqual(f.state().worldDiscoveredObjects, before.worldDiscoveredObjects)
        const packets = discover(150102)
        assert.deepEqual(read(packets, 'WorldObjDiscovery').u32s, [150102])
        const expected = [{ map_id: 100, obj_id: 150102 }]
        assert.deepEqual(read(packets, 'WorldMapMarkListSync').objs, expected)
        assert.deepEqual(f.state().petEggs, before.petEggs)
        assert.equal(f.state().worldObjects['100:' + obj_id].complete, false)
        f.call('WorldObjInteract', { objs: [{ obj: { obj_id, complete: true, pos, state_data: {} }, pos }] })
        assert.equal(f.state().petEggs.length, (before.petEggs?.length ?? 0) + 1)
        const login = f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(read(login, 'WorldMapMarkListSync').objs, expected)
    } finally {
        f.store.close()
    }
})

test('logged task enemy discovery persists map/object marks without task credit and validates the whole batch', () => {
    const store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        session = {}
    let seq = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) })
    }
    try {
        call('EnterGame', { open_id: 'discovery-test' })
        store.transact(session.id, 0, (s) => {
            s.world.map_id = 6228
            const graph = new TaskGraphs(tables).get(104009)
            s.tasks = [
                {
                    task_id: 104009,
                    nodes: [{ ...makeNode(graph, 5, s), client_before: true }],
                    finish_nodes: [2, 9, 10, 3, 4],
                    reward_nodes: [],
                    client_trace: true,
                    start_time: 1,
                },
            ]
            s.taskRecords = tables
                .get('task')
                .filter((t) => t.type === 1)
                .map((t) => ({ task_id: t.id, count: 1, time: 1 }))
            s.taskEpochs[104009] = 1
            delete s.pendingTaskStorySync
        })
        const request = { u32s: [104009004] }
        assert.equal(
            createHash('sha256')
                .update(protocol.encode(protocol.byName.get('CSProtoWorldObjDiscovery').req, request))
                .digest('hex'),
            'c51e182e25947b4f12bc22a01a8741407bbea650583a79d438c21c9b8590f856',
        )
        const before = store.load(session.id).state,
            packets = call('WorldObjDiscovery', request),
            mark = packets.find((p) => protocol.byId.get(p.id).name === 'CSProtoWorldMapMarkListSync')
        assert.ok(mark)
        assert.ok(
            protocol
                .decode(protocol.byId.get(mark.id).rsp, mark.payload)
                .objs.some((o) => o.map_id === 6228 && o.obj_id === 104009004),
        )
        assert.deepEqual(protocol.decode(protocol.byId.get(9137).rsp, packets.find((p) => p.id === 9137).payload), {
            u32s: [104009004],
        })
        assert.deepEqual(
            store.load(session.id).state.tasks.find((t) => t.task_id === 104009),
            before.tasks.find((t) => t.task_id === 104009),
        )
        assert.deepEqual(store.load(session.id).state.player.sbag_infos, before.player.sbag_infos)
        call('WorldObjDiscovery', { u32s: [104009004, 104009004] })
        assert.equal(store.load(session.id).state.worldDiscoveredObjects.length, 1)
        const snapshot = store.load(session.id).state
        assert.throws(() => call('WorldObjDiscovery', { u32s: [104009006, 4294967295] }), /not in current map/)
        assert.deepEqual(store.load(session.id).state.worldDiscoveredObjects, snapshot.worldDiscoveredObjects)
        assert.throws(() => call('WorldObjDiscovery', { u32s: [0] }), /Invalid discovery/)
        call('WorldObjDiscovery', { u32s: [2100044] })
        assert.equal(store.load(session.id).state.worldDiscoveredObjects.length, 2)
        store.transact(session.id, 0, (s) => {
            s.world.map_id = 6224
        })
        assert.throws(() => call('WorldObjDiscovery', request), /not in current map/)
        const enter = protocol.byName.get('CSProtoEnterGame')
        const login = game.dispatch(
                {},
                { id: enter.id, seq: seq++, payload: protocol.encode(enter.req, { open_id: 'discovery-test' }) },
            ),
            restored = login.find((p) => protocol.byId.get(p.id).name === 'CSProtoWorldMapMarkListSync')
        assert.ok(
            protocol
                .decode(protocol.byId.get(restored.id).rsp, restored.payload)
                .objs.some((o) => o.obj_id === 104009004 && o.map_id === 6228),
        )
    } finally {
        store.close()
    }
})
