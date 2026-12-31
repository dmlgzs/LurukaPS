import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { queryWorldObjectStates } from '../src/world-object-aoi.js'
import { tableExportManifest } from '../src/table-source.js'

test('9170 separates dynamic records from undeclared maps and checks the current static definition without combat', () => {
    const tables = new Tables(configuration().tables)
    const data = tableExportManifest(tables)
    assert(!data.names.has('worldmap_904') && data.names.has('worldmap_100'))
    const obj_id = 10000000
    const state = {
        world: { map_id: 904 },
        worldObjects: {
            '904:10000000': {
                obj_id,
                active: true,
                complete: false,
                pos: { x: 1, y: 2, z: 3 },
                expand_data: { dynamic_obj: { spawner_id: 550008 } },
            },
        },
        get combat() {
            assert.fail('object-state lookup must not inspect enemy actors')
        },
    }
    const query = (ids) => queryWorldObjectStates(tables, state, ids).data_list
    assert.deepEqual(query([obj_id, 111]), [
        { obj_id, state: 1 },
        { obj_id: 111, state: 0 },
    ])
    state.world.map_id = 100
    const get = tables.get.bind(tables)
    tables.get = (name) => {
        if (name === 'worldmap_100') throw Object.assign(new Error('declared map missing'), { code: 'ENOENT' })
        return get(name)
    }
    assert.throws(() => query([400613]), /declared map missing/)
    tables.get = get
    assert.deepEqual(query([400613]), [{ obj_id: 400613, state: 1 }])
    state.worldObjects['100:400613'] = { obj_id: 400613, complete: true }
    assert.deepEqual(query([400613]), [{ obj_id: 400613, state: 2 }])
    tables.find('worldmap_100', 400613).position = 'invalid'
    assert.throws(
        () => query([400613]),
        (e) => e.code === ErrorCode.GameConfig,
    )
})

test('9170 cold login with no calendar resets only when an expired resource is queried before the first tick', () => {
    const name = 'legacy-daily-login',
        f = petModelFixture(name)
    try {
        const fruit = new WorldObjectCatalog(f.tables).object(100, 400613)
        const key = '100:400613',
            session = {}
        const yesterday = f.game.clock() - 86400
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 10045)), {
                pos: fruit.pos,
                client_loaded: true,
            })
            delete s.worldDailyCollectionClock
            s.worldObjects = {
                [key]: {
                    obj_id: 400613,
                    active: false,
                    complete: true,
                    time: yesterday,
                    pos: fruit.pos,
                    claims: { complete: true },
                },
            }
        })
        f.call('EnterGame', { open_id: name }, session)
        const query = (obj_id) => f.call('ClientQueryObjInfo', { obj_id }, session)
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const before = f.state()
        assert.equal(before.world.map_id, 100)
        assert.equal(before.worldDailyCollectionClock, undefined)
        assert.deepEqual(
            query([100002]).map((p) => p.id),
            [9170],
        )
        assert.deepEqual(f.state(), before)
        const packets = query([400613, 100002])
        const reset = packets.find((p) => p.id === 9103 && decode(p).map_info?.default_objs?.includes(400613))
        const response = packets.find((p) => p.id === 9170)
        assert(reset && packets.indexOf(reset) < packets.indexOf(response))
        assert.deepEqual(decode(response).data_list, [
            { obj_id: 400613, state: 1 },
            { obj_id: 100002, state: 1 },
        ])
        const after = f.state()
        assert.equal(after.worldObjects[key].complete, false)
        assert.deepEqual(after.player.sbag_infos, before.player.sbag_infos)
        assert.deepEqual(
            query([400613]).map((p) => p.id),
            [9170],
        )
        assert(
            !f.game
                .tick(session.id, session)
                .some((p) => p.id === 9103 && decode(p).map_info?.default_objs?.includes(400613)),
        )
    } finally {
        f.store.close()
    }
})

test('9170 first query at daily reset publishes the new life before the reply and resumes read-only polling', () => {
    const f = petModelFixture('first-query-refresh')
    try {
        const obj = new WorldObjectCatalog(f.tables).object(100, 400613)
        let now = f.game.clock()
        f.game.clock = () => now
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = obj.pos
            s.world.client_loaded = true
        })
        f.call('WorldObjInteract', {
            objs: [{ obj: { obj_id: 400613, complete: true, state_data: {} }, interact_type: 2, pos: obj.pos }],
        })
        const query = () => f.call('ClientQueryObjInfo', { obj_id: [400613] })
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        const result = (frames) => decode(frames.find((p) => p.id === 9170)).data_list
        const closed = f.state()
        now = closed.worldDailyCollectionClock.next_time - 1
        assert.deepEqual(result(query()), [{ obj_id: 400613, state: 2 }])
        now++
        const encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9170).rsp) throw Error('daily-query-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(query, /daily-query-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), closed)
        const frames = query()
        const reset = frames.find((p) => p.id === 9103 && decode(p).map_info?.default_objs?.includes(400613))
        assert(reset && frames.indexOf(reset) < frames.findIndex((p) => p.id === 9170))
        assert.deepEqual(result(frames), [{ obj_id: 400613, state: 1 }])
        assert.deepEqual(f.state().player.sbag_infos, closed.player.sbag_infos)
        const changes = () => f.store.db.prepare('select total_changes() as n').get().n
        const writes = changes()
        const repeated = query()
        assert.deepEqual(
            repeated.map((p) => p.id),
            [9170],
        )
        assert.deepEqual(result(repeated), [{ obj_id: 400613, state: 1 }])
        assert.equal(changes(), writes)
    } finally {
        f.store.close()
    }
})

test('current9170 returns complete facts for every queried object without creating actors or rewriting an unchanged profile', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        now = 1800000000,
        game = new Game(protocol, store, tables, { clock: () => now })
    let seq = 1
    const call = (name, data) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
        },
        query = (obj_id) => call('ClientQueryObjInfo', { obj_id }),
        loaded = () => store.load(session.id),
        reply = (packets) => protocol.decode('cs.SCClientQueryObjInfo', packets.find((p) => p.id === 9170).payload)
    try {
        call('EnterGame', { open_id: 'solo-current-object-query' })
        const rows = tables.get('worldmap_100'),
            other = rows.find((row) => tables.find('world_spawner', row.spawnerId)?.basicType !== 2)
        assert.equal(tables.find('worldmap_100', 903429).initialCompleteState, 1)
        assert(tables.find('world_spawner', 753014).basicType === 2)
        store.transact(session.id, 0, (draft) => {
            draft.world.map_id = 100
            draft.tasks = []
        })
        const initial = reply(query([100002, 903429]))
        assert.deepEqual(initial.data_list, [
            { obj_id: 100002, state: 1 },
            { obj_id: 903429, state: 2 },
        ])
        store.transact(session.id, 0, (draft) => {
            draft.worldObjects ??= {}
            draft.worldObjects['100:100002'] = {
                obj_id: 100002,
                active: false,
                complete: false,
                state_data: { step: 1, complete: true },
            }
            draft.worldObjects['100:100003'] = { obj_id: 100003, complete: true }
            draft.worldObjects['100:903429'] = { obj_id: 903429, complete: false }
            draft.worldObjects['200:100002'] = { obj_id: 100002, complete: true }
            draft.worldObjects['100:4294967294'] = { obj_id: 4294967294, complete: true }
            draft.worldObjects['100:10000000'] = {
                obj_id: 10000000,
                active: true,
                complete: false,
                pos: { x: 100, y: 100, z: 100 },
                expand_data: { dynamic_obj: { spawner_id: 753014 } },
            }
        })
        const ids = [100002, 100003, 903429, 10000000, 4294967294, other.id, 100002],
            before = loaded(),
            packets = query(ids)
        assert.deepEqual(
            packets.map((p) => p.id),
            [9170],
        )
        assert.deepEqual(reply(packets).data_list, [
            { obj_id: 100002, state: 1 },
            { obj_id: 100003, state: 2 },
            { obj_id: 903429, state: 1 },
            { obj_id: 10000000, state: 1 },
            { obj_id: 4294967294, state: 0 },
            { obj_id: other.id, state: 0 },
        ])
        assert.deepEqual(loaded(), before, 'A status query must not create AOI/combat, mutate collection, or write SQL')
        query(ids)
        assert.deepEqual(loaded(), before, 'Repeated0.3s polling is unchanged and must not increment the revision')
        const original = protocol.encode
        try {
            protocol.encode = function (name, value, ...args) {
                if (name === 'cs.SCClientQueryObjInfo') throw Error('injected-object-query-codec')
                return original.call(this, name, value, ...args)
            }
            assert.throws(() => query(ids), /injected-object-query-codec/)
        } finally {
            protocol.encode = original
        }
        assert.deepEqual(loaded(), before)
        assert.throws(
            () => query(Array(101).fill(100002)),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => query([0]),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(loaded(), before)
        store.transact(session.id, 0, (draft) => {
            draft.worldObjects['100:10000000'].complete = true
        })
        assert.deepEqual(reply(query([10000000])).data_list, [{ obj_id: 10000000, state: 2 }])
        store.transact(session.id, 0, (draft) => {
            draft.worldObjects['100:100003'].complete = 1
        })
        const damaged = loaded()
        assert.throws(
            () => query([100003]),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(
            loaded(),
            damaged,
            'Do not coerce damaged flags into valid completion or repair them during a query',
        )
    } finally {
        store.close()
    }
})
