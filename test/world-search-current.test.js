import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { combatState } from '../src/combat-state.js'
import { activateCombatGroup, recordCombatEnemyDeath } from '../src/combat-enemy-lifecycle.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { configuredEnemyGroupAppearance } from '../src/world-enemy-appearance.js'
import { registerWorldSearch } from '../src/handlers/world-search.js'

test('11077 keeps dynamic targets on maps without static rows and retries declared data after a read error', () => {
    const tables = new Tables(configuration().tables)
    const get = tables.get.bind(tables)
    let failed = true
    tables.get = (name) => {
        assert.notEqual(name, 'worldmap_904')
        if (name === 'worldmap_100' && failed)
            throw Object.assign(new Error('declared map missing'), { code: 'ENOENT' })
        return get(name)
    }
    const handlers = new Map()
    registerWorldSearch((name, fn) => handlers.set(name, fn), tables)
    const pos = { x: 100, y: 100, z: 100 },
        obj_id = 10000000
    const state = {
        world: { map_id: 904, pos },
        worldObjects: {
            '904:10000000': {
                obj_id,
                active: true,
                complete: false,
                pos,
                expand_data: { dynamic_obj: { spawner_id: 550008 } },
            },
        },
    }
    const search = () => handlers.get('WorldObjSearch')({ state }, { search_type: 3, search_range: 1 })
    assert.deepEqual(search().results, [{ obj_id, pos, search_type: 1 }])
    state.world.map_id = 100
    assert.throws(search, /declared map missing/)
    failed = false
    state.world.pos = new WorldObjectCatalog(tables).object(100, 2100014).pos
    assert.equal(search().results[0].obj_id, 2100014)
})

test('11077 reuses only immutable candidate keys, rechecking the live search scope and replaced or mutable rows', () => {
    const tables = new Tables(configuration().tables),
        handlers = new Map()
    registerWorldSearch((name, fn) => handlers.set(name, fn), tables)
    const pos = { x: 100, y: 0, z: 100 }
    const egg = (obj_id) => ({
        obj_id,
        active: true,
        complete: false,
        pos,
        expand_data: { dynamic_obj: { spawner_id: 550008 } },
    })
    const first = egg(10000000),
        second = egg(10000001)
    const late = { obj_id: 10000002, pos, active: true, complete: false, expand_data: {} }
    let scans = 0
    const source = Object.freeze({
        '904:10000000': first,
        '904:10000001': second,
        '904:10000002': late,
        '905:10000003': egg(10000003),
    })
    const records = new Proxy(source, {
        ownKeys(target) {
            scans++
            return Reflect.ownKeys(target)
        },
    })
    const state = { world: { map_id: 904, pos }, worldObjects: records }
    const search = (search_type = 1) =>
        handlers
            .get('WorldObjSearch')({ state }, { search_type, search_range: 1 })
            .results.map((r) => r.obj_id)
    assert.deepEqual(search(2), [])
    const cold = scans
    assert(cold > 0)
    assert.deepEqual(search(), [10000000, 10000001])
    state.world.pos = { ...pos, x: 1000 }
    assert.deepEqual(search(), [])
    state.world.pos = pos
    first.complete = true
    late.expand_data.dynamic_obj = { spawner_id: 550008 }
    assert.deepEqual(search(), [10000001, 10000002])
    assert.equal(scans, cold)
    state.world.map_id = 905
    assert.deepEqual(search(), [10000003])
    state.world.map_id = 904
    state.worldObjects = Object.freeze({ '904:10000004': egg(10000004) })
    assert.deepEqual(search(), [10000004])
    state.worldObjects = {}
    assert.deepEqual(search(), [])
    state.worldObjects['904:10000005'] = egg(10000005)
    assert.deepEqual(search(), [10000005])
})

test('current11077 returns the official dynamic egg from 9103 in mixed search and ignores unavailable records', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables),
        account = store.login('world-search-dynamic', (id, openId) => seedPlayer(tables, id, openId)),
        entry = protocol.byName.get('CSProtoWorldObjSearch')
    try {
        // 20261210234144 lines 41/46 and 20261211000513 line 8229.
        const obj_id = 10000477,
            pos = { x: -24952, y: 16983, z: -72151 }
        const dynamic_obj = {
            refresh_pos_id: 150102,
            spawner_id: 550008,
            expand_id: 0,
            source_type: 3,
            refresh_id: 1501,
        }
        const row = { obj_id, pos, active: true, complete: false, expand_data: { dynamic_obj } }
        assert.equal(tables.find('world_spawner', dynamic_obj.spawner_id).objectType, 31)
        assert.equal(tables.find('worldmap_100', obj_id), undefined)
        store.transact(account.id, 0, (s) => {
            s.world.map_id = 100
            s.world.pos = { ...pos }
            s.worldObjects = {
                '100:10000477': row,
                '100:10000478': { ...row, obj_id: 10000478, active: false },
                '100:10000479': { ...row, obj_id: 10000479, complete: true },
                '101:10000480': { ...row, obj_id: 10000480 },
                '100:10000481': { ...row, obj_id: 10000482 },
                '100:10000483': {
                    ...row,
                    obj_id: 10000483,
                    expand_data: { dynamic_obj: { ...dynamic_obj, expand_id: -1 } },
                },
            }
        })
        const changes = () => store.db.prepare('SELECT total_changes() AS n').get().n
        const before = changes()
        const packets = game.dispatch(
            { id: account.id },
            {
                id: entry.id,
                seq: 1,
                payload: protocol.encode(entry.req, { search_type: 3, search_count: 3, search_range: 100 }),
            },
        )
        assert.equal(packets.length, 1)
        const response = protocol.decode(entry.rsp, packets[0].payload)
        assert.equal(response.search_type, 3)
        assert.deepEqual(response.results, [{ obj_id, pos, search_type: 1 }])
        assert.equal(changes(), before)
    } finally {
        store.close()
    }
})

test('current11077 resolves the official special slot with zeroed member data and still excludes real deaths', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => 1797342619 }),
        account = store.login('world-search-sparse', (id, openId) => seedPlayer(tables, id, openId)),
        session = { id: account.id },
        entry = protocol.byName.get('CSProtoWorldObjSearch'),
        target = new WorldObjectCatalog(tables).object(100, 6101566),
        payload = protocol.encode(entry.req, { search_type: 2, search_count: 1, search_range: 1 })
    let seq = 1
    const search = () =>
        protocol.decode(entry.rsp, game.dispatch(session, { id: entry.id, seq: seq++, payload })[0].payload).results
    try {
        // 20261215214826 line 161, 9103/38. The empty FObjInfo is a slot placeholder.
        store.transact(account.id, 0, (s) => {
            s.world.map_id = 100
            s.world.pos = { ...target.pos }
            s.worldObjects = {
                '100:6101566': {
                    obj_id: 6101566,
                    time: 1797342619,
                    next_time: 1797343219,
                    active: true,
                    complete: false,
                    expand_data: {
                        battle_group: {
                            special_type: 4,
                            special_index: 0,
                            color: 0,
                            colorful: 1014,
                            world_indexes: [0],
                            monsters: [{ uid: '0', enemy_pack: 0, id: 0, hp: 0, alive_state: 0 }],
                        },
                    },
                },
            }
        })
        const changes = () => store.db.prepare('SELECT total_changes() AS n').get().n
        const track = () => {
            const request = protocol.byName.get('CSProtoTrackPetReq')
            const packets = game.dispatch(session, {
                id: request.id,
                seq: seq++,
                payload: protocol.encode(request.req, { pet_id: 500127, ts: 7 }),
            })
            const update = packets.find((packet) => packet.id === 18053)
            return protocol.decode(protocol.byId.get(update.id).rsp, update.payload)
        }
        const before = changes()
        assert.deepEqual(search(), [
            { obj_id: 6101566, pos: target.pos, search_type: 2, special_type: 4, pet_id: 500127, color: 0 },
        ])
        assert.deepEqual(track(), { map_id: 100, obj_id: 6101566, pos: target.pos, ts: 7 })
        assert.equal(changes(), before)
        store.transact(account.id, 0, (s) => {
            s.worldObjects['100:6101566'].expand_data.battle_group.monsters[0] = {
                uid: String((3n << 56n) | 6101566n),
                enemy_pack: 310098,
                id: 310098,
                hp: 0,
                alive_state: 1,
            }
        })
        assert.deepEqual(search(), [])
        assert.notEqual(track().obj_id, 6101566)
        store.transact(account.id, 0, (s) => {
            s.worldObjects['100:6101566'].expand_data.battle_group.monsters = [{}]
            const uid = String((3n << 56n) | 6101566n)
            s.petTrackingDeaths = { 100: { [uid]: { time: 1797342619, object_id: 6101566, slot: 0, pack_id: 310098 } } }
        })
        assert.deepEqual(search(), [])
        assert.notEqual(track().obj_id, 6101566)
    } finally {
        store.close()
    }
})

test('current11077 searches a current visible egg from deferred position without completing it or flushing SQL', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        catalog = new WorldObjectCatalog(tables),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables),
        account = store.login('world-search-current', (id, openId) => seedPlayer(tables, id, openId)),
        session = { id: account.id },
        entry = protocol.byName.get('CSProtoWorldObjSearch'),
        target = catalog.object(100, 2100014),
        request = { search_type: 1, search_count: 1, search_range: Math.ceil(0.5) }
    let seq = 1
    const call = () =>
            game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) }),
        state = () => store.load(account.id).state,
        sql = () => store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(account.id)
    try {
        assert.equal(entry.id, 11077)
        assert.equal(target.spawner.objectType, 31)
        assert.equal(target.row.initStatus, 0)
        assert.equal(target.row.appearCond, '')
        assert.equal(target.row.disappearCond, '')
        store.transact(account.id, 0, (s) => {
            // Explicit current-map checkpoint: this test exercises the query,
            // not prerequisite story travel or wild-egg reward selection.
            s.world.map_id = 100
            s.world.pos = { ...target.pos, x: target.pos.x + 200 }
            s.worldObjects = {}
        })
        assert(!protocol.decode(entry.rsp, call()[0].payload).results.some((r) => r.obj_id === target.row.id))
        store.transact(
            account.id,
            0,
            (s) => {
                s.world.pos = { ...target.pos }
            },
            { defer: true },
        )
        const pending = store.pending.get(account.id),
            before = structuredClone(pending.state),
            saved = sql(),
            changes = store.db.prepare('SELECT total_changes() AS n').get().n,
            packets = call(),
            response = protocol.decode(entry.rsp, packets[0].payload)
        assert.equal(packets.length, 1)
        assert.equal(packets[0].id, entry.id)
        assert.equal(response.search_type, 1)
        assert.equal(response.results.length, 1)
        assert.equal(response.results[0].obj_id, target.row.id)
        assert.deepEqual(response.results[0].pos, target.pos)
        assert.strictEqual(store.pending.get(account.id), pending)
        assert.deepEqual(pending.state, before)
        assert.deepEqual(sql(), saved)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(state().worldObjects['100:' + target.row.id], undefined, 'search is not create, collect or reward')
        const encode = protocol.encode
        protocol.encode = function (type, data) {
            if (type === entry.rsp) throw Error('world-search-current-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(call, /world-search-current-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.strictEqual(store.pending.get(account.id), pending)
        assert.deepEqual(pending.state, before)
        assert.deepEqual(sql(), saved)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.equal(protocol.decode(entry.rsp, call()[0].payload).results[0].obj_id, target.row.id)
    } finally {
        store.close()
    }
})

test('current11077 v5 finds the fixed customized appearance without sync and respects the current enemy life', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        catalog = new WorldObjectCatalog(tables),
        store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables),
        account = store.login('world-search-special-current', (id, openId) => seedPlayer(tables, id, openId)),
        session = { id: account.id },
        entry = protocol.byName.get('CSProtoWorldObjSearch'),
        target = catalog.object(100, 4500137),
        root = ((3n << 56n) | BigInt(target.row.id)).toString(),
        key = '100:' + target.row.id,
        request = { search_type: 2, search_count: 1, search_range: 1 }
    let seq = 1
    const call = () =>
            game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) }),
        result = () => protocol.decode(entry.rsp, call()[0].payload).results,
        checkpoint = (fn) => store.transact(account.id, 0, fn)
    try {
        assert.equal(store.layoutVersion, 5)
        assert.equal(entry.id, 11077)
        assert.equal(target.spawner.objectType, 50)
        assert.equal(target.row.expandId, 713)
        assert.deepEqual(configuredEnemyGroupAppearance(tables, target.row.expandId), {
            special: 4,
            color: 0,
            colorful: 1007,
            index: 0,
            packId: 40311145,
            enemyId: 311145,
            displayCount: 1,
        })
        checkpoint((s) => {
            s.world.map_id = 100
            s.world.pos = { ...target.pos, x: target.pos.x + 200 }
            s.worldObjects = {}
        })
        assert.equal(result().length, 0)
        store.transact(
            account.id,
            0,
            (s) => {
                s.world.pos = { ...target.pos }
            },
            { defer: true },
        )
        const pending = store.pending.get(account.id),
            before = structuredClone(pending.state),
            changes = store.db.prepare('SELECT total_changes() AS n').get().n,
            packets = call(),
            expected = {
                obj_id: target.row.id,
                pos: target.pos,
                search_type: 2,
                special_type: 4,
                pet_id: 500134,
                color: 0,
            }
        assert.equal(packets.length, 1)
        assert.equal(packets[0].id, entry.id)
        assert.deepEqual(protocol.decode(entry.rsp, packets[0].payload).results, [expected])
        assert.strictEqual(store.pending.get(account.id), pending)
        assert.deepEqual(pending.state, before)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        const encode = protocol.encode
        protocol.encode = function (type, data) {
            if (type === entry.rsp) throw Error('world-search-special-codec')
            return encode.call(this, type, data)
        }
        try {
            assert.throws(call, /world-search-special-codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(pending.state, before)
        assert.equal(store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.deepEqual(result(), [expected])

        checkpoint((s) => {
            s.worldObjects[key] = {
                map_id: 100,
                obj_id: target.row.id,
                pos: { ...target.pos },
                expand_data: {
                    battle_group: {
                        special_type: 2,
                        special_index: 0,
                        color: 8,
                        world_indexes: [0],
                        monsters: [{ uid: root, enemy_pack: 40311145, id: 311145, hp: 10, alive_state: 0 }],
                    },
                },
            }
        })
        assert.deepEqual(result(), [expected], 'fixed client appearance overrides the server special fields')
        checkpoint((s) => {
            s.worldObjects[key].expand_data.battle_group.world_indexes = []
        })
        assert.equal(result().length, 0, 'the visible slot list still controls presence')
        checkpoint((s) => {
            s.worldObjects[key].expand_data.battle_group.world_indexes = [0]
            const battle = combatState(s, 1)
            activateCombatGroup(s, { root, scopeKey: 'search-current', packIds: [40311145] })
            const enemy = enemyDefinition(tables, s, root)
            recordCombatEnemyDeath(s, root, { ...enemy, uuid: root, hp: 0, alive_state: 1, updated_at: 1 })
            delete battle.entities[root]
        })
        assert.equal(store.load(account.id).state.combat.entities[root], undefined)
        assert.equal(result().length, 0, 'a current terminal survives entity-cache eviction')
        checkpoint((s) => {
            const battle = s.combat,
                old = structuredClone(battle.enemyTerminals[root])
            activateCombatGroup(s, { root, scopeKey: 'search-next', packIds: [40311145] })
            // A retained stale fact cannot hide the new authoritative life.
            battle.enemyTerminals[root] = old
        })
        assert.deepEqual(result(), [expected])
    } finally {
        store.close()
    }
})
