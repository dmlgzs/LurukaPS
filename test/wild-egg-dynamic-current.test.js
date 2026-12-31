import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedWorldObjectSnapshot } from '../src/saved-world-objects.js'
import { initializeWorldDailyCollections, ensureMapEggs } from '../src/world-daily-collections.js'

test('9133 mirrors a picked egg to the remote map cache once and rolls back a failed 9200', () => {
    const f = petModelFixture('dynamic-egg-picked-remote')
    try {
        const { game, protocol, session } = f
        const cache = new Map()
        function apply(packets) {
            for (const packet of packets.filter((p) => p.id === 9200)) {
                const data = protocol.decode(protocol.byId.get(9200).rsp, packet.payload)
                assert.equal(data.map_id, 100)
                for (const obj of data.objs) cache.set(obj.obj_id, obj)
            }
        }
        apply(
            game.dispatch(session, {
                id: 9199,
                seq: 500,
                payload: protocol.encode(protocol.byId.get(9199).req, { u32: 100 }),
            }),
        )
        const eggs = () =>
            [...cache.values()].filter((x) => x.active && x.expand_data?.dynamic_obj?.refresh_id === 1501)
        assert.equal(eggs().length, 20)
        const first = eggs()[0]
        f.store.transact(session.id, 0, (state) => {
            state.tasks = []
            Object.assign(state.world, { map_id: 100, pos: first.pos, client_loaded: true })
        })
        const pickup = () =>
            f.call('WorldObjInteract', {
                objs: [
                    { obj: { obj_id: first.obj_id, complete: true, pos: first.pos, state_data: {} }, pos: first.pos },
                ],
            })
        const before = f.state(),
            encode = protocol.encode
        try {
            protocol.encode = function (name, ...args) {
                if (name === protocol.byId.get(9200).rsp) throw Error('remote egg codec')
                return encode.call(this, name, ...args)
            }
            assert.throws(pickup, /remote egg codec/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const packets = pickup()
        assert.equal(packets.filter((p) => p.id === 9200).length, 1)
        assert(packets.findIndex((p) => p.id === 9200) > packets.findIndex((p) => p.id === 9133))
        assert(packets.some((p) => p.id === 9103))
        const ids = [...cache.keys()]
        apply(packets)
        assert.equal(eggs().length, 19)
        const retired = cache.get(first.obj_id)
        assert.equal(retired.active, false)
        assert.equal(retired.complete, true)
        assert.equal(retired.next_time, first.next_time)
        assert(!retired.claims)
        cache.clear()
        apply(packets)
        assert.deepEqual([...cache.keys()], ids)
        assert(!pickup().some((p) => p.id === 9200))
        assert.equal(f.state().petEggs.length, (before.petEggs?.length ?? 0) + 1)
        assert.deepEqual(f.state().worldDailyCollectionClock.eggRounds, before.worldDailyCollectionClock.eggRounds)
    } finally {
        f.store.close()
    }
})

test('9199 remote egg cache gets the current round before visiting and reuses it without writes', () => {
    const f = petModelFixture('egg-remote-query')
    try {
        const { game, protocol, session } = f
        const map = f.state().world.map_id
        assert.notEqual(map, 101)
        let seq = 500,
            now = game.clock()
        game.clock = () => now
        const query = () => {
            const packets = game.dispatch(session, {
                id: 9199,
                seq: seq++,
                payload: protocol.encode(protocol.byId.get(9199).req, { u32: 101 }),
            })
            assert(packets.some((p) => p.id === 9199))
            assert.equal(packets.filter((p) => p.id === 9200).length, 1)
            const data = protocol.decode(protocol.byId.get(9200).rsp, packets.find((p) => p.id === 9200).payload)
            assert.equal(data.map_id, 101)
            return data.objs.filter((o) => o.expand_data?.dynamic_obj?.refresh_id === 1502)
        }
        const first = query()
        assert.equal(first.length, 30)
        assert.equal(new Set(first.map((o) => o.expand_data.dynamic_obj.refresh_pos_id)).size, 30)
        const revision = () => f.store.load(session.id).revision
        const before = revision()
        assert(Number.isSafeInteger(before))
        assert.deepEqual(query(), first)
        assert.equal(revision(), before)
        now = Number(first[0].next_time)
        const next = query()
        assert.equal(next.filter((o) => o.active).length, 30)
        const cached = new Map(first.map((o) => [o.obj_id, o]))
        for (const obj of next) cached.set(obj.obj_id, obj)
        assert.equal([...cached.values()].filter((o) => o.active).length, 30)
        assert.equal(query().length, 30)
        now = Number(next.find((o) => o.active).next_time)
        const packet = game.tick(session.id, session).find((p) => p.id === 9200)
        const tick = protocol.decode(protocol.byId.get(9200).rsp, packet.payload)
        assert.equal(tick.map_id, 101)
        assert.equal(tick.objs.filter((o) => o.active).length, 30)
        assert.equal(tick.objs.filter((o) => !o.active).length, 30)
        assert(next.filter((o) => o.active).every((o) => !first.some((old) => old.obj_id === o.obj_id)))
        assert.equal(f.state().world.map_id, map)
    } finally {
        f.store.close()
    }
})
test('9103 wild egg rounds persist point selection and replace only the current three-day cycle', () => {
    const f = petModelFixture('dynamic-rotation')
    try {
        const { tables } = f
        const now = Date.parse('2026-12-08T12:00:00+08:00') / 1000
        const state = { world: { map_id: 100 }, worldObjects: {} }
        const rows = () =>
            savedWorldObjectSnapshot(tables, state, 100).filter((o) => o.expand_data?.dynamic_obj?.refresh_id === 1501)
        ensureMapEggs({ tables, state, now })
        const first = rows()
        assert.equal(first.length, 20)
        assert.equal(new Set(first.map((o) => o.expand_data.dynamic_obj.refresh_pos_id)).size, 20)
        assert.equal(first[0].next_time, Date.parse('2026-12-10T04:00:00+08:00') / 1000)
        state.world.difficulty = 2
        ensureMapEggs({ tables, state, now: now + 1 })
        assert.deepEqual(rows(), first)
        initializeWorldDailyCollections(tables, state, first[0].next_time + 6 * 86400)
        assert.equal(rows().length, 20)
        assert(!rows().some((o) => first.some((p) => p.obj_id === o.obj_id)))
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 100
            s.tasks = []
        })
        f.call('EnterWorldMap', { map_id: 100 })
        assert.equal(
            Object.values(f.state().worldObjects).filter((o) => o.expand_data?.dynamic_obj?.refresh_id === 1501).length,
            20,
        )
    } finally {
        f.store.close()
    }
})

test('admitted current dynamic egg can be picked through9133 without a fabricated static map row', async () => {
    const f = petModelFixture('wild-egg-dynamic-current'),
        objectId = 19000001,
        inactiveId = 19000002,
        nextTime = f.game.clock() + 3600,
        pos = { x: 100, y: 200, z: 300 },
        // Current receiver admits kind26 as WorldItemServerInstance (agent8).
        guid = ((26n << 56n) | BigInt(objectId)).toString(),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        ack = (packets, name) => decode(packets.find((p) => p.id === f.protocol.byName.get('CSProto' + name).id)),
        pickup = (id) => ({ objs: [{ obj: { obj_id: id, complete: true, pos, state_data: {} }, pos }] })
    try {
        const spawner = f.tables
            .get('world_spawner')
            .find(
                (s) =>
                    s.objectType === 31 &&
                    f.tables.find('world_item', s.resourceId) &&
                    !f.tables.get('pet_egg').some((e) => e.worldItemId === s.resourceId),
            )
        assert(spawner, 'current full-model fallback source must exist')
        assert(!f.tables.get('worldmap_100').some((row) => row.id === objectId))
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.world.pos = pos
            // Trusted dynamic-envelope checkpoint, not an economy receipt or
            // a claim that the natural spawn scheduler has been simulated.
            s.worldObjects ??= {}
            for (const [id, active] of [
                [objectId, true],
                [inactiveId, false],
            ])
                s.worldObjects[`100:${id}`] = {
                    obj_id: id,
                    active,
                    complete: false,
                    next_time: nextTime,
                    across_day: true,
                    pos,
                    expand_data: { dynamic_obj: { spawner_id: spawner.id, expand_id: 0 } },
                }
        })
        assert.equal(
            ack(f.call('ClientQueryObjInfo', { obj_id: [objectId] }), 'ClientQueryObjInfo').data_list[0].state,
            1,
        )
        const appearance = f.call('TryCreateWorldObj', { objs: [guid] })
        assert.equal(ack(appearance, 'TryCreateWorldObj').objs[0].guid, guid)
        const appear = appearance.find((p) => p.id === f.protocol.byName.get('SCProtoObjAppearNtf').id)
        assert.equal(decode(appear).agent_type, 8)
        const beforeEggs = f.state().petEggs?.length ?? 0,
            packets = f.call('WorldObjInteract', pickup(objectId)),
            received = ack(packets, 'WorldObjInteract').objs[0],
            result = received.rewards.rewards
        const snapshot = () => savedWorldObjectSnapshot(f.tables, f.state(), 100).find((obj) => obj.obj_id === objectId)
        for (const object of [received.obj, snapshot()]) {
            assert.equal(object.complete, true)
            assert.equal(object.active, false)
            assert.equal(object.next_time, nextTime)
            assert.equal(object.across_day, true)
            assert.equal(object.claims, undefined)
        }
        assert.equal(result.length, 1)
        const afterPickup = ack(f.call('WorldObjSearch', { search_type: 1, search_range: 1 }), 'WorldObjSearch')
        assert(!afterPickup.results.some((r) => r.obj_id === objectId || r.obj_id === inactiveId))
        assert.equal(result[0].itemtype, 14)
        assert.equal(f.state().petEggs.length, beforeEggs + 1)
        assert.equal(f.state().wildEggAcquisition.count, 1)
        const { worldItemInteractionSource } = await import('../src/world-object-aoi.js')
        assert.throws(
            () => worldItemInteractionSource(f.tables, { ...f.state(), sharedTeamRun: {} }, objectId),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.equal(f.state().worldObjects[`100:${objectId}`].claims.wild_egg_v1.basis, 'full-prefab-path')
        assert.equal(
            ack(f.call('ClientQueryObjInfo', { obj_id: [objectId] }), 'ClientQueryObjInfo').data_list[0].state,
            2,
        )
        assert.deepEqual(
            ack(f.call('WorldObjInteract', pickup(objectId)), 'WorldObjInteract').objs[0].rewards.rewards,
            [],
        )
        assert.equal(f.state().wildEggAcquisition.count, 1)
        const before = f.state()
        assert.equal(snapshot().active, false)
        assert.equal(snapshot().next_time, nextTime)
        assert.throws(
            () => f.call('WorldObjInteract', pickup(inactiveId)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), before)
        assert.throws(
            () => f.call('WorldObjInteract', pickup(19000003)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), before)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 101
        })
        const elsewhere = f.state()
        assert.throws(
            () => f.call('WorldObjInteract', pickup(objectId)),
            (error) => error.code === ErrorCode.WorldObjExist,
        )
        assert.deepEqual(f.state(), elsewhere)
        assert.equal(f.state().wildEggAcquisition.count, 1)
    } finally {
        f.store.close()
    }
})
