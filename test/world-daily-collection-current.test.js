import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { tableExportManifest } from '../src/table-source.js'
import { Tables } from '../src/player.js'
import { worldDailyCollectionsDue, initializeWorldDailyCollections } from '../src/world-daily-collections.js'

test('daily task-gated resources recover a previously unscheduled claim and give a fresh 9133 harvest only after reset', () => {
    const f = petModelFixture('world-daily-task-gate')
    const boundary = Date.UTC(2027, 0, 17, 20) / 1000
    let now = boundary - 60
    f.game.clock = () => now
    try {
        const fruit = new WorldObjectCatalog(f.tables).object(200, 400103)
        assert.equal(fruit.row.appearCond, '12045#106009#10')
        const key = '200:400103'
        const done = {
            obj_id: fruit.row.id,
            active: false,
            complete: true,
            time: now - 86400,
            claims: { complete: true },
            pos: fruit.pos,
        }
        const locked = {
            tasks: [{ task_id: 106009, finish_nodes: [] }],
            taskRecords: [{ task_id: 106009, count: 1 }],
            worldObjects: { [key]: structuredClone(done) },
        }
        assert.deepEqual(initializeWorldDailyCollections(f.tables, locked, now).resets, [])
        assert.deepEqual(locked.worldObjects[key], done)
        locked.tasks[0].finish_nodes = [10]
        assert.equal(initializeWorldDailyCollections(f.tables, locked, now).resets.length, 1)
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            state.taskRecords = [{ task_id: 106009, count: 1 }]
            Object.assign(state.world, { map_id: 200, pos: fruit.pos, client_loaded: true })
            state.worldDailyCollectionClock = { version: 1, bySpawner: true, next_time: 0 }
            state.worldObjects = { [key]: done }
        })
        const refresh = () =>
            f.game
                .tick(f.session.id, f.session)
                .filter((p) => p.id === 9103)
                .flatMap(
                    (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).map_info?.default_objs ?? [],
                )
        const claim = () => {
            const packets = f.call('WorldObjInteract', {
                objs: [{ obj: { obj_id: fruit.row.id, complete: true }, pos: fruit.pos, interact_type: 2 }],
            })
            return f.protocol.decode(f.protocol.byId.get(9133).rsp, packets.find((p) => p.id === 9133).payload).objs[0]
        }
        const bag = f.state().player.sbag_infos
        assert.deepEqual(refresh(), [fruit.row.id])
        assert.deepEqual(f.state().player.sbag_infos, bag)
        assert.equal(worldDailyCollectionsDue(f.state(), now), false)
        const first = claim()
        assert(first.rewards.rewards.length)
        assert.equal(first.obj.next_time, boundary)
        assert.equal(first.obj.across_day, true)
        assert.equal(claim().rewards.rewards.length, 0)
        now = boundary
        assert.deepEqual(refresh(), [fruit.row.id])
        assert.deepEqual(refresh(), [])
        assert(claim().rewards.rewards.length)
    } finally {
        f.store.close()
    }
})

test('daily spawner calendar recovers unlisted trees and visibility-tagged bushes without replaying rewards', () => {
    const f = petModelFixture('daily-spawner-recovery')
    const boundary = Date.UTC(2027, 0, 17, 20) / 1000
    let now = boundary - 60
    f.game.clock = () => now
    try {
        const world = new WorldObjectCatalog(f.tables)
        const tree = world.object(101, 5900967)
        assert.equal(tree.spawner.spawnerReborn, '2')
        assert(
            !f.tables
                .get('world_collecting')
                .some((r) => String(r.spawnerId).split('|').includes(String(tree.spawner.id))),
        )
        assert.equal(world.object(100, 7000374).row.commonTag, '10000')
        const done = (obj_id) => ({
            obj_id,
            active: false,
            complete: true,
            time: now - 86400,
            last_reward_step: 2,
            claims: { complete: true },
        })
        const story = done(2200192)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 101
            s.world.pos = tree.pos
            s.world.client_loaded = true
            s.worldDailyCollectionClock = { version: 1, next_time: 0 }
            s.worldObjects = {
                '101:5900967': done(5900967),
                '101:5901046': {
                    obj_id: 5901046,
                    time: now - 86400,
                    complete: false,
                    state_data: { cur_hp: 3360 },
                    claims: {},
                },
                '100:7000374': done(7000374),
                '101:2200192': story,
            }
        })
        const before = f.state().player.sbag_infos
        const refresh = () =>
            f.game
                .tick(f.session.id, f.session)
                .filter((p) => p.id === 9103)
                .flatMap(
                    (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).map_info?.default_objs ?? [],
                )
        assert.deepEqual(refresh().sort(), [5900967, 5901046])
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert.equal(saved.worldObjects['101:5900967'].last_reward_step, 0)
        assert.equal(saved.worldObjects['101:5901046'].state_data.cur_hp, undefined)
        assert.equal(saved.worldObjects['100:7000374'].complete, false)
        assert.deepEqual(saved.worldObjects['101:2200192'], story)
        assert.deepEqual(saved.player.sbag_infos, before)
        assert.equal(worldDailyCollectionsDue(saved, now), false)
        const beforeCount = saved.worldMaterialCollectionProgress?.count ?? 0
        const collect = () =>
            f.call('WorldObjInteract', {
                objs: [
                    {
                        obj: { obj_id: tree.row.id, complete: true, state_data: { step: 1 } },
                        pos: tree.pos,
                        interact_type: 2,
                    },
                ],
            })
        const packet = collect().find((p) => p.id === 9133)
        const [collected] = f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).objs
        assert.deepEqual(collected.drop_ids, [41092])
        assert.equal(collected.obj.next_time, boundary)
        assert.equal(collected.obj.across_day, true)
        assert(collected.rewards.rewards.length > 1)
        assert.equal(f.state().worldMaterialCollectionProgress.count, beforeCount + 1)
        collect()
        assert.equal(f.state().worldMaterialCollectionProgress.count, beforeCount + 1)
        const after = f.state().player.sbag_infos
        now = boundary
        assert.deepEqual(refresh(), [tree.row.id])
        assert.deepEqual(f.state().player.sbag_infos, after)
        assert.equal(f.state().worldMaterialCollectionProgress.count, beforeCount + 1)
        assert.equal(worldDailyCollectionsDue(f.state(), now), false)
    } finally {
        f.store.close()
    }
})

test('daily resources and scene catalogs reuse only the same table index and retain strict keys', () => {
    const tables = new Tables()
    const name = 'worldmap_100',
        rows = [{ id: 1 }, { id: '1' }, { id: 1 }]
    tables.cache.set(name, rows)
    const scene = new WorldObjectCatalog(tables),
        overlay = new WorldObjectCatalog(tables)
    overlay.cache.set(name, [{ id: 1, override: true }])
    assert.equal(tables.find(name, '1'), rows[2])
    assert.equal(scene.find(name, '1'), rows[1])
    assert.equal(scene.indexes.get(name), tables.indices.get(name))
    assert.equal(overlay.find(name, 1).override, true)
    assert.equal(scene.find(name, 1), rows[2])
})

test('daily resource calendar skips only source-undeclared scenes and rolls back when a declared worldmap is unavailable', () => {
    const f = petModelFixture('world-daily-collection-source'),
        fruit = new WorldObjectCatalog(f.tables).object(100, 200874),
        key = `100:${fruit.row.id}`,
        boundary = Date.UTC(2027, 0, 17, 20) / 1000,
        find = f.tables.find,
        mapEntry = f.protocol.byName.get('CSProtoWorldMapSync'),
        disk = () => committedPlayer(f.store, f.session.id),
        count = () =>
            f
                .state()
                .player.sbag_infos.items.filter((row) => row.itemid === 400601)
                .reduce((n, row) => n + row.itemnum, 0)
    let now = boundary - 60,
        damaged = false,
        undeclaredLookups = 0
    f.game.clock = () => now
    try {
        const manifest = tableExportManifest(f.tables)
        assert(manifest.names.has('worldmap_100'))
        assert(!manifest.names.has('worldmap_904'))
        assert.equal(f.tables.find('world_city', 904).type, 1)
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.client_loaded = true
            s.world.pos = fruit.pos
            s.worldObjects ??= {}
            // Preserve an unknown legacy record in a city whose static table
            // is not shipped. Do not manufacture an object or reward for it.
            s.worldObjects['904:1'] = { obj_id: 1, active: false, complete: true, time: boundary - 100 }
            delete s.worldDailyCollectionClock
        })
        f.call('WorldObjInteract', {
            objs: [{ obj: { obj_id: fruit.row.id, complete: true, state_data: {} }, interact_type: 2 }],
        })
        assert.equal(f.state().worldObjects[key].next_time, boundary)
        const initial = count(),
            unknown = structuredClone(f.state().worldObjects['904:1'])
        f.tables.find = function (name, id) {
            if (name === 'worldmap_904') undeclaredLookups++
            if (damaged && name === 'worldmap_100')
                throw Object.assign(new Error('Declared daily collection worldmap missing'), { code: 'ENOENT' })
            return find.call(this, name, id)
        }
        now = boundary
        damaged = true
        const before = f.state(),
            beforeDisk = disk()
        assert.throws(() => f.game.tick(f.session.id, f.session), /Declared daily collection worldmap missing/)
        assert.equal(undeclaredLookups, 0, 'the complete source manifest settles an undeclared scene before lookup')
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        assert.equal(f.state().worldDailyCollectionClock.next_time, boundary, 'failed refresh remains due')
        damaged = false
        const frames = f.game.tick(f.session.id, f.session),
            resetIds = frames
                .filter((p) => p.id === mapEntry.id)
                .flatMap((p) => f.protocol.decode(mapEntry.rsp, p.payload).map_info?.default_objs ?? [])
        assert(resetIds.includes(fruit.row.id))
        assert.equal(f.state().worldObjects[key].complete, false)
        assert.deepEqual(f.state().worldObjects['904:1'], unknown)
        assert.equal(count(), initial, 'retry resets the resource without granting a second reward')
        assert.equal(undeclaredLookups, 0)
    } finally {
        f.tables.find = find
        f.store.close()
    }
})

test('ordinary daily resources reset complete and partial states at the current business boundary without rewards or offline accumulation', () => {
    const f = petModelFixture('world-daily-collection-current'),
        world = new WorldObjectCatalog(f.tables),
        fruit = world.object(100, 200874),
        wood = world.object(100, 400374),
        boundary = Date.UTC(2027, 0, 17, 20) / 1000,
        key = (source) => `100:${source.row.id}`,
        record = (source) => f.state().worldObjects?.[key(source)],
        count = () =>
            f
                .state()
                .player.sbag_infos.items.filter((row) => row.itemid === 400601)
                .reduce((n, row) => n + row.itemnum, 0),
        mapEntry = f.protocol.byName.get('CSProtoWorldMapSync'),
        interactEntry = f.protocol.byName.get('CSProtoWorldObjInteract'),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        resets = (frames) =>
            frames.filter((p) => p.id === mapEntry.id).flatMap((p) => decode(p).map_info?.default_objs ?? []),
        request = { objs: [{ obj: { obj_id: fruit.row.id, complete: true, state_data: {} }, interact_type: 2 }] },
        reward = (frames) => decode(frames.find((p) => p.id === interactEntry.id)).objs[0].rewards.rewards,
        packet = f.game.packet
    let now = boundary - 60
    f.game.clock = () => now
    try {
        assert.equal(f.tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME').value, '4')
        for (const source of [fruit, wood]) {
            assert.equal(source.spawner.objectType, 12)
            assert.equal(source.spawner.spawnerReborn, '2')
            assert(!source.row.appearCond && !source.row.disappearCond && !source.row.isstory)
        }
        f.store.transact(f.session.id, 0, (s) => {
            // A loaded ordinary world and a saved partially gathered tree;
            // no completed fruit or daily-reset receipt is injected.
            s.tasks = []
            s.world.map_id = 100
            s.world.client_loaded = true
            s.world.pos = fruit.pos
            s.worldObjects ??= {}
            delete s.worldDailyCollectionClock // Earlier saves had no calendar cache.
            s.worldObjects[key(wood)] = {
                obj_id: wood.row.id,
                active: true,
                complete: false,
                pos: wood.pos,
                time: 0, // Preserve unknown old acquisition time; do not backdate it.
                state_data: { step: 1, complete: false },
                claims: { 'step:1': true },
            }
        })
        const initial = count()
        const scheduled = f.game.tick(f.session.id, f.session)
        assert(!resets(scheduled).includes(wood.row.id), 'undated partial state is not reset retroactively')
        assert.equal(record(wood).next_time, boundary, 'an idle old account arms its next known boundary')
        assert.equal(record(wood).time, 0)
        assert.equal(count(), initial)
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemid, 400601)
        assert.equal(count(), initial + 1)
        assert.equal(record(fruit).next_time, boundary)
        assert.equal(record(wood).time, 0)
        assert.equal(record(wood).next_time, boundary)
        assert.equal(record(wood).state_data.step, 1, 'undated history is preserved until the next known reset')
        assert.deepEqual(reward(f.call('WorldObjInteract', request)), [])
        now = boundary - 1
        assert(!resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        assert.equal(record(fruit).complete, true)
        now = boundary
        const before = f.state(),
            disk = () => committedPlayer(f.store, f.session.id),
            beforeDisk = disk()
        let intercepted = false
        f.game.packet = function (id, value, ...args) {
            if ((id === mapEntry.id || id === mapEntry.name) && value?.map_info?.default_objs?.includes(fruit.row.id)) {
                intercepted = true
                throw new Error('daily resource reset encoding failed')
            }
            return packet.call(this, id, value, ...args)
        }
        assert.throws(() => f.game.tick(f.session.id, f.session), /daily resource reset encoding failed/)
        assert(intercepted)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        f.game.packet = packet
        const reset = f.game.tick(f.session.id, f.session)
        assert(resets(reset).includes(fruit.row.id))
        assert(resets(reset).includes(wood.row.id))
        for (const source of [fruit, wood]) {
            assert.equal(record(source).active, true)
            assert.equal(record(source).complete, false)
            assert.deepEqual(record(source).state_data, { step: 0, complete: false })
            assert.deepEqual(record(source).claims, {})
            assert.deepEqual(disk().persisted.worldObjects[key(source)], record(source))
        }
        assert.equal(count(), initial + 1, 'reset changes world state, not inventory')
        assert(!resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        const queried = f.call('ClientQueryObjInfo', { obj_id: [fruit.row.id, wood.row.id] }),
            queryEntry = f.protocol.byName.get('CSProtoClientQueryObjInfo')
        assert(decode(queried.find((p) => p.id === queryEntry.id)).data_list.every((row) => row.state === 1))
        now++
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemnum, 1)
        assert.equal(count(), initial + 2)
        assert.equal(record(fruit).next_time, boundary + 86400)
        assert.deepEqual(reward(f.call('WorldObjInteract', request)), [])
        // Several unplayed daily periods regenerate one current resource;
        // they do not generate an accumulated inventory reward.
        now = boundary + 3 * 86400 + 600
        assert(resets(f.game.tick(f.session.id, f.session)).includes(fruit.row.id))
        assert.equal(count(), initial + 2)
        assert.equal(reward(f.call('WorldObjInteract', request))[0].itemnum, 1)
        assert.equal(count(), initial + 3)
    } finally {
        f.game.packet = packet
        f.store.close()
    }
})
