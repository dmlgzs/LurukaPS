import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { newStarterProfile } from '../src/starter-profile.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { currentDefaultTransferPoint } from '../src/world-point-access.js'
import { ErrorCode } from '../src/error-codes.js'
import { pointSource } from './world-point-activation-current-fixture.js'

const cfg = configuration(),
    base = new Tables(cfg.tables),
    now = 1800000000
function fixture(name, tables = base) {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => now }),
        session = {}
    store.login(name, (id, account) => {
        const state = seedPlayer(tables, id, account)
        state.starterProfile = newStarterProfile('normal')
        state.world.points = []
        delete state.world.unlockAllMaps
        return state
    })
    let seq = 1
    const frame = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return { id: e.id, seq: seq++, payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0) }
    }
    const dispatch = (frame) => game.dispatch(session, frame),
        call = (name, r) => dispatch(frame(name, r)),
        state = () => store.load(session.id).state,
        edit = (fn) => store.transact(session.id, 0, fn),
        raw = () => ({
            player: store.load(session.id),
            rows: store.db.prepare('SELECT state,revision,updated_at FROM players').all(),
            logs: store.db.prepare('SELECT * FROM request_log ORDER BY id').all(),
            sequences: store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            pending: [...store.pending],
        })
    call('EnterGame', { open_id: name })
    assert.equal(state().starterProfile.mode, 'normal')
    assert.deepEqual(state().world.points, [])
    // Explicit normal progression LEAF checkpoint, not complete startup replay.
    edit((s) => {
        const source = pointSource(tables),
            g = new TaskGraphs(tables).get(106010)
        Object.assign(s.world, { map_id: 100, pos: source.pos })
        s.tasks = []
        const task = acceptTask(g, s, now)
        task.nodes = [makeNode(g, 153, s)]
        task.finish_nodes = [185]
    })
    call('WorldTimeSync', { world_time: 43200 })
    assert(new SystemUnlocks(tables).inspect(state()).unlocked.includes(151))
    const enter = (id) => {
        const p = tables.find('world_borthpos', id)
        return call('EnterWorldMap', { map_id: p.cityId, point_id: id })
    }
    return {
        tables,
        protocol,
        store,
        game,
        session,
        state,
        edit,
        raw,
        frame,
        dispatch,
        call,
        enter,
        close: () => store.close(),
    }
}
function unchanged(f, fn, predicate) {
    const before = f.raw()
    assert.throws(fn, predicate)
    assert.deepEqual(f.raw(), before)
}
const assets = (s) =>
    structuredClone({
        bag: s.player.sbag_infos,
        heros: s.player.heros_info.heros,
        pets: s.pets,
        eggs: s.petEggs,
        souls: s.player.soulessence_infos,
        ornaments: s.ornaments,
    })
const modified = (name, id, change) => {
    const values = structuredClone(base.get(name))
    change(
        values.find((r) => r.id === id),
        values,
    )
    const tables = Object.create(base)
    tables.get = (key) => (key === name ? values : base.get(key))
    tables.find = (key, target) => (key === name ? values.find((r) => r.id === Number(target)) : base.find(key, target))
    return tables
}

test('9132 sends whole-degree story rotation and waits for the new area from normal movement', () => {
    const f = fixture('open-world-cutscene-pose')
    try {
        // Official 20261211002946, 9853 at 110 and 9132 / 9103 at 113 / 117.
        const graph = new TaskGraphs(base).get(206047)
        f.edit((s) => {
            s.tasks = []
            const task = acceptTask(graph, s, now)
            task.nodes = [makeNode(graph, 3, s)]
            task.finish_nodes = [1, 2]
        })
        const frames = f.call('WorldPoint', { point_id: 100008, client_trans_data: 2 })
        const data = f.protocol.decode(f.protocol.byId.get(9103).rsp, frames.find((p) => p.id === 9103).payload)
        const move = data.map_info.players[0].move.at(-1)
        assert.deepEqual(move.pos, { x: -20057, y: 14702, z: -68172 })
        assert.equal(move.angle, 4200)
        assert.equal(move.area_id, 0)
        assert.equal(f.state().world.area_id, 0)
        const manager = f.state().player.group_mgrs.find((row) => row.type === 1)
        const uuid = manager.groups.find((row) => row.id === manager.cur_group).control
        f.call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid, info: { pos: move.pos, angle: 42, area_id: 100004 } }] },
        })
        assert.equal(f.state().world.area_id, 100004)
        assert.equal(f.state().world.angle, 4200)
    } finally {
        f.close()
    }
})

test('9132 follows only the current task map checkpoint, without unlocking it or bypassing the next story action', () => {
    const f = fixture('active-task-map-point')
    try {
        const graph = new TaskGraphs(base).get(108016)
        f.edit((s) => {
            s.tasks = []
            const task = acceptTask(graph, s, now)
            task.nodes = [{ ...makeNode(graph, 41, s), client_before: true }]
            task.finish_nodes = [38, 39, 40]
            s.world.points = [10050]
        })
        // Let normal auto-accept settle after replacing this fixture's active tasks.
        f.call('WorldTimeSync', { world_time: 43200 })
        const before = structuredClone(f.state().tasks)
        const denied = (request) =>
            unchanged(
                f,
                () => f.call('WorldPoint', request),
                (e) => e.code === ErrorCode.PointInvalid,
            )
        denied({ point_id: 10024 })
        denied({ point_id: 1001443, client_trans_data: 2 })
        const frames = f.call('WorldPoint', { point_id: 1001443 })
        assert(frames.some((p) => p.id === 9132))
        assert.deepEqual(f.state().world.pos, base.position(base.find('world_borthpos', 1001443)).pos)
        assert.deepEqual(f.state().world.points, [10050])
        assert.deepEqual(f.state().tasks, before)
        f.edit((s) => {
            const task = s.tasks.find((t) => t.task_id === 108016)
            task.nodes = [
                {
                    ...makeNode(graph, 42, s),
                    client_before: true,
                    node_values: [1, 1],
                    client_cond_after: [true, true],
                },
            ]
            task.finish_nodes.push(41)
        })
        denied({ point_id: 1001443 })
        // Official 20261215214826 lines 1473, 1510, 1517–1518.
        const after = f.call('WorldPoint', { point_id: 10024, client_trans_data: 2 })
        const sync = after.findIndex((p) => p.id === 9103)
        assert(sync >= 0 && sync < after.findIndex((p) => p.id === 9132))
        const data = f.protocol.decode(f.protocol.byId.get(9103).rsp, after[sync].payload)
        assert.equal(data.cmd, 19)
        assert.equal(data.client_trans_data, 2)
        assert.deepEqual(data.map_info.players[0].move[0].pos, { x: -56154, y: 13263, z: 4948 })
        assert.equal(data.map_info.players[0].move[0].angle, 25800)
        assert.equal(data.map_info.players[0].move[0].area_id, 0)
        assert.equal(data.map_info.area_id, 0)
        assert.deepEqual(f.state().world.points, [10050])
    } finally {
        f.close()
    }
})

test('9132 stuck task selection follows the traced type priority and expires on node changes', () => {
    const f = fixture('out-stuck-trace')
    try {
        const graphs = new TaskGraphs(base)
        f.edit((s) => {
            s.tasks = []
            s.player.basic_info.lv = 30
            s.world.points = [10050]
            for (const [taskId, nodeId] of [
                [216007, 22],
                [108016, 41],
            ]) {
                const graph = graphs.get(taskId)
                const task = acceptTask(graph, s, now)
                task.nodes = [{ ...makeNode(graph, nodeId, s), client_before: true }]
                task.client_trace = true
            }
        })
        const stuck = (point_id) => f.call('WorldPoint', { point_id, is_stuck: true })
        const reject = (point) =>
            unchanged(
                f,
                () => stuck(point),
                (e) => e.code === ErrorCode.PointInvalid,
            )
        reject(10081)
        stuck(1001443)
        assert.equal(f.state().world.point_id, 1001443)
        f.edit((s) => {
            const task = s.tasks.find((row) => row.task_id === 108016)
            task.finish_nodes.push(41)
            task.nodes = [makeNode(graphs.get(108016), 42, s)]
        })
        reject(1001443)
        reject(10081)
        f.call('TaskClientTrace', { task_id: 108016, is_trace: false })
        // The fixture also auto-accepts the opening quest. Its checkpoint
        // belongs to another map, but that does not promote the side quest.
        assert(f.state().tasks.some((row) => row.task_id === 106001 && row.client_trace))
        reject(10081)
        f.call('TaskClientTrace', { task_id: 106001, is_trace: false })
        stuck(10081)
        assert.equal(f.state().world.point_id, 10081)
        assert.deepEqual(f.state().world.points, [10050])
        f.call('TaskClientTrace', { task_id: 216007, is_trace: false })
        reject(10081)
    } finally {
        f.close()
    }
})

test('9132 stuck recovery admits only the nearest extra point and respects unlocked star priority', () => {
    const f = fixture('out-stuck-unlocked-point')
    try {
        const request = (point_id) => f.call('WorldPoint', { point_id, is_stuck: true })
        const target = base.position(base.find('world_borthpos', 10001))
        f.edit((s) => {
            s.world.pos = { ...target.pos, x: target.pos.x + 100 }
        })
        const before = assets(f.state())
        unchanged(
            f,
            () => request(10045),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: 10001 }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        const packets = request(10001)
        const sync = packets.findIndex((p) => p.id === 9103)
        assert(sync >= 0 && sync < packets.findIndex((p) => p.id === 9132))
        assert.deepEqual(f.state().world.pos, target.pos)
        assert.deepEqual(f.state().world.points, [])
        assert.deepEqual(assets(f.state()), before)
        f.edit((s) => {
            s.world.pos = { x: 0, y: 900000, z: 0 }
        })
        request(10045)
        assert.equal(f.state().world.point_id, 10045)
        f.edit((s) => {
            s.world.pos = target.pos
            s.world.points = [10050]
        })
        unchanged(
            f,
            () => request(10001),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        request(10050)
        assert.deepEqual(f.state().world.points, [10050])
    } finally {
        f.close()
    }
})

test('9132 uses the main map birth only until a local transfer marker is available', () => {
    const f = fixture('main-world-marker-fallback')
    try {
        const main = base.get('world_borthpos').find((p) => p.cityId === 100 && p.mainPoint === 1)
        assert.equal(main.id, 10045)
        const before = assets(f.state())
        const frames = f.call('WorldPoint', { point_id: main.id, trans_type: 0, is_stuck: false })
        const update = frames.findIndex((p) => p.id === 9103)
        assert(update >= 0 && update < frames.findIndex((p) => p.id === 9132))
        assert.deepEqual(f.state().world.pos, base.position(main).pos)
        assert.deepEqual(f.state().world.points, [])
        assert.deepEqual(assets(f.state()), before)
        const denied = (request) =>
            unchanged(
                f,
                () => f.call('WorldPoint', request),
                (e) => e.code === ErrorCode.PointInvalid,
            )
        denied({ point_id: 10001 })
        // Recovery has its own nearest-point selection; this main birth is
        // no longer the selected point after moving to the other location.
        f.edit((s) => {
            s.world.pos = base.position(base.find('world_borthpos', 10001)).pos
        })
        denied({ point_id: main.id, is_stuck: true })
        f.edit((s) => s.world.points.push(10050))
        denied({ point_id: main.id })
        f.call('WorldPoint', { point_id: 10050 })
        assert.equal(f.state().world.point_id, 10050)
        f.enter(101027)
        denied({ point_id: 10101 }) // default marker 101027 wins over the local main birth
    } finally {
        f.close()
    }
})

test('9132 validates each destination once per source but still rejects duplicate and changed map bindings', () => {
    const point = base.find('world_borthpos', 101027)
    const name = 'worldmap_' + point.cityId
    const original = base.get(name)
    let scans = 0
    let source = new Proxy(original, {
        get(rows, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) scans++
            return rows[key]
        },
    })
    const tables = Object.create(base)
    tables.get = (key) => (key === name ? source : base.get(key))
    const lookup = () => currentDefaultTransferPoint(tables, { world: { map_id: point.cityId } }, point)
    const first = lookup()
    assert.equal(first.pointId, point.id)
    assert.equal(scans, original.length)
    assert.deepEqual(lookup(), first)
    assert.equal(scans, original.length)
    const target = original.find((row) => row.id === first.objectId)
    source = [...original, { ...target }]
    assert.throws(lookup, { code: ErrorCode.GameConfig })
    source = original.map((row) => (row === target ? { ...row, expandId: 0 } : row))
    assert.throws(lookup, { code: ErrorCode.GameConfig })
    source = original
    assert.deepEqual(lookup(), first)
})

test('neutral default admission uses current city/type2/lock0 and reciprocal transfer source, not all birth defaults or GM flags', () => {
    const eligible = []
    for (const marker of base.get('world_filter_mark').filter((m) => [2, 44].includes(m.markType))) {
        const point = base.find('world_borthpos', marker.posId)
        if (point?.cityId !== marker.worldId || point.type !== 2 || point.lockPoint !== 0) continue
        const result = currentDefaultTransferPoint(
            base,
            { world: { map_id: point.cityId, points: [], unlockAllMaps: true } },
            point,
        )
        if (result) eligible.push(result.pointId)
    }
    assert.deepEqual(
        [...new Set(eligible)].sort((a, b) => a - b),
        [20005, 101027],
    )
    assert.equal(
        currentDefaultTransferPoint(
            base,
            { world: { map_id: 100, points: [], unlockAllMaps: true } },
            base.find('world_borthpos', 10001),
        ),
        null,
    )
    const p = base.find('world_borthpos', 10050)
    assert.equal(p.lockPoint, 1)
    assert.equal(currentDefaultTransferPoint(base, { world: { map_id: 100 } }, p), null)
})

test('actual current same-scene9132 returns both normal defaults with empty stored points without granting point entitlement or rewards', () => {
    const f = fixture('default-world-point-positive')
    try {
        for (const id of [20005, 101027]) {
            f.enter(id)
            const point = base.find('world_borthpos', id),
                destination = base.position(point),
                before = assets(f.state()),
                revision = f.state().worldPointRewardRevision
            f.edit((s) => {
                s.world.pos = { ...s.world.pos, x: s.world.pos.x + 1000 }
            })
            const frames = f.call('WorldPoint', { point_id: id, trans_type: 0, is_stuck: false })
            assert(frames.some((p) => p.id === 9132))
            assert(frames.some((p) => p.id === 9103))
            for (const pointSync of frames.filter((p) => p.id === 9105))
                assert.deepEqual(f.protocol.decode(f.protocol.byId.get(9105).rsp, pointSync.payload).u32s ?? [], [])
            assert.equal(f.state().world.map_id, point.cityId)
            assert.equal(f.state().world.point_id, id)
            assert.deepEqual(f.state().world.pos, destination.pos)
            assert.deepEqual(f.state().world.points, [])
            assert.equal(f.state().worldPointRewardRevision, revision)
            assert.notEqual(f.state().world.unlockAllMaps, true)
            assert.deepEqual(assets(f.state()), before)
        }
    } finally {
        f.close()
    }
})

test('existing owned point qualification keeps locked and cross-map saved-asset paths unchanged', () => {
    const f = fixture('default-world-point-owned')
    try {
        f.call('WorldObjInteract', pointSource(base).request)
        assert(f.state().world.points.includes(10050))
        assert(f.call('WorldPoint', { point_id: 10050 }).some((p) => p.id === 9132))
        // Explicit already-owned legacy membership; not a new grant producer.
        f.edit((s) => {
            s.world.points.push(20005)
        })
        assert(f.call('WorldPoint', { point_id: 20005 }).some((p) => p.id === 9132))
        assert.equal(f.state().world.map_id, 200)
        assert(f.state().world.points.includes(10050) && f.state().world.points.includes(20005))
    } finally {
        f.close()
    }
})

test('current unowned lock1, story birth/clone, other-city default and GM-flag-only attempts are rejected atomically', () => {
    const f = fixture('default-world-point-denied')
    try {
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: 10050 }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: 20005 }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        f.edit((s) => {
            s.world.unlockAllMaps = true
        })
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: 101027 }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        const story = base.find('world_borthpos', 10201)
        assert.notEqual(story.type, 2)
        f.edit((s) => Object.assign(s.world, base.position(story)))
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: story.id }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        const object = base.find('worldmap_6219', 1500001),
            clone = base.find('world_borthpos', 621901)
        assert(clone)
        f.edit((s) => Object.assign(s.world, base.position(clone)))
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: clone.id }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
        unchanged(
            f,
            () => f.call('WorldPoint', { point_id: object.expandId }),
            (e) => e.code === ErrorCode.PointInvalid,
        )
    } finally {
        f.close()
    }
})

test('duplicate markers and cross-scene cloned FK cannot authorize an implicit default', () => {
    const marker = base.get('world_filter_mark').find((m) => m.worldId === 200 && m.posId === 20005)
    const cases = [
        [modified('world_filter_mark', marker.id, (row, rows) => rows.push({ ...row })), ErrorCode.GameConfig],
        // The same low object ID1500001 is a type3 NPC on map200 and a
        // type21 story clone on6219. Neither can substitute for200006.
        [
            modified('world_filter_mark', marker.id, (row) => {
                row.worldmapId = 1500001
            }),
            ErrorCode.InvalidArgument,
        ],
        [
            modified('worldmap_200', marker.worldmapId, (row) => {
                row.cityId = 6219
            }),
            ErrorCode.GameConfig,
        ],
    ]
    for (const [index, [tables, code]] of cases.entries()) {
        const f = fixture('default-world-point-source-' + index, tables)
        try {
            f.enter(20005)
            unchanged(
                f,
                () => f.call('WorldPoint', { point_id: 20005 }),
                (e) => e.code === code,
            )
        } finally {
            f.close()
        }
    }
})

test('actual9132 ACK codec and SQL failure roll back position/transport tuple, then the same real frame retries', () => {
    const f = fixture('default-world-point-atomic')
    try {
        f.enter(20005)
        const target = base.position(base.find('world_borthpos', 20005)).pos
        f.edit((s) => {
            s.world.pos = { ...s.world.pos, x: s.world.pos.x + 1000 }
        })
        const frame = f.frame('WorldPoint', { point_id: 20005, trans_type: 0, is_stuck: false }),
            packet = f.game.packet
        let observedDestination = false
        f.game.packet = function (name, value, options) {
            if (
                name === 'CSProtoWorldMapSync' &&
                value.map_info?.players?.some((p) => p.move?.some((m) => m.pos?.x === target.x))
            )
                observedDestination = true
            if (name === 9132) {
                assert(observedDestination)
                throw Error('default-point-codec')
            }
            return packet.call(this, name, value, options)
        }
        unchanged(f, () => f.dispatch(frame), /default-point-codec/)
        assert(observedDestination)
        f.game.packet = packet
        f.store.db.exec(
            "CREATE TRIGGER default_point_fail BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'default-point-sql'); END",
        )
        unchanged(f, () => f.dispatch(frame), /default-point-sql/)
        f.store.db.exec('DROP TRIGGER default_point_fail')
        assert(f.dispatch(frame).some((p) => p.id === 9132))
        assert.deepEqual(f.state().world.pos, target)
        assert.deepEqual(f.state().world.points, [])
    } finally {
        f.close()
    }
})

test('default point admission keeps common System null/stale metadata strict and rolls back the transport', () => {
    for (const variant of ['null', 'stale']) {
        const f = fixture('default-world-point-system-' + variant)
        try {
            f.enter(20005)
            f.edit((s) => {
                s.world.pos = { ...s.world.pos, x: s.world.pos.x + 1000 }
                if (variant === 'null') s.systemUnlockProgress = null
                else s.systemUnlockProgress.sourceHash = 'stale'
            })
            unchanged(
                f,
                () => f.call('WorldPoint', { point_id: 20005 }),
                (e) => e.code === ErrorCode.GameConfig,
            )
        } finally {
            f.close()
        }
    }
})
