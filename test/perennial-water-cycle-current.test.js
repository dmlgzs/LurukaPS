import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { gridAnchor } from '../src/home-grid.js'
import { perennialDefinition, perennialWaterDue, refreshPerennialWater } from '../src/perennial-crops.js'

test('current88 reopens a second watering window within the same24h fruit round through one COW deadline tick', () => {
    const cfg = configuration(),
        tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:')
    let now = 1800000000,
        seq = 1
    const session = {},
        game = new Game(protocol, store, tables, { clock: () => now, rng: (max) => max - 1 })
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state,
        field = () => state().home.builds.find((b) => b.guid === 100),
        crop = () => field().crop_info,
        plan = () => state().home.cropOutcomes[100],
        sql = () => store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(session.id)
    try {
        call('EnterGame', { open_id: 'perennial-water-cycle' })
        const seed = tables.find('home_seeds', 88),
            seedItem = tables.get('common_item').find((r) => r.type === 310 && r.subId === seed.id)
        store.transact(session.id, 0, (s) => {
            s.player.basic_info.lv = 40
            s.tasks = []
            s.taskRecords = [{ task_id: 106010, count: 1 }]
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            const type = tables.find('home_fieldtype', 3),
                building = tables.find('home_building', type.homeBuildingId),
                group = tables.get('home_building_group').find((r) => r.groupId === building.groupId)
            s.home.builds.push({
                guid: 100,
                build_id: building.id,
                build_type: group.type,
                status: 1,
                locate: { block_id: 102, anchor: gridAnchor(-50, 10), direction: 0 },
                crop_info: { field_type: 3, water_num: type.waterMax, water_max: type.waterMax },
            })
            grantRewards(tables, s, [{ itemtype: 3, itemid: seedItem.id, itemnum: 1 }])
        })
        call('EnterHome', { creator_id: session.id })
        call('FieldPlant', { plant_info: [{ build_guid: 100, seed_id: seedItem.id }] })
        call('FieldWater', { build_guid: 100 })
        call('WaterFinish', { build_guid: 100 })
        now = plan().ready
        call('FieldHarvest', { build_guid: 100 })
        assert.equal(crop().state, 3)
        const round = structuredClone(plan()),
            { water } = perennialDefinition(tables, seed)
        assert(
            round.ready - round.started > 2 * water[0],
            'actual88 repeat interval admits at least two watering windows',
        )
        now += water[0] + 1
        call('FieldWater', { build_guid: 100 })
        call('WaterFinish', { build_guid: 100 })
        assert.equal(crop().fruit_grow_water_num, water[1])
        const deadline = state().home.perennialWaterSchedule.next_at
        assert.equal(deadline, now + water[0] + 1)
        // Warm ordinary calendar/production notices before the water deadline,
        // so the due event takes the real borrowed-home deferred tick branch.
        now = deadline - 1
        game.tick(session.id, session)
        assert.equal(crop().fruit_grow_water_num, water[1])
        now = deadline
        const outside = { ...state(), world: { ...state().world, map_id: 100 }, home: { ...state().home } }
        Object.defineProperty(outside.home, 'builds', {
            get() {
                throw Error('outside-home scan')
            },
        })
        assert.equal(perennialWaterDue(tables, outside, now), false)
        assert.deepEqual(refreshPerennialWater(tables, outside, now), [])
        const before = structuredClone(state()),
            beforeSql = sql(),
            encode = protocol.encode,
            transact = store.transact
        let borrowedHome = false
        store.transact = function (id, message, fn, options) {
            if (message === 0 && options?.fork) {
                const fork = options.fork
                options = {
                    ...options,
                    fork(base) {
                        const draft = fork(base)
                        borrowedHome ||= draft.home === base.home
                        return draft
                    },
                }
            }
            return transact.call(this, id, message, fn, options)
        }
        protocol.encode = function (type, value) {
            if (type === protocol.byName.get('CSProtoHomeSync').rsp) throw Error('perennial-water-first-packet')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => game.tick(session.id, session), /perennial-water-first-packet/)
        } finally {
            protocol.encode = encode
            store.transact = transact
        }
        assert(borrowedHome, 'the injected tick genuinely borrows the base home before the observer COW')
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        const output = game.tick(session.id, session),
            syncId = protocol.byName.get('CSProtoHomeSync').id,
            updates = output
                .filter((p) => p.id === syncId)
                .map((p) => protocol.decode(protocol.byName.get('CSProtoHomeSync').rsp, p.payload))
        assert.equal(updates.length, 1)
        assert.deepEqual(
            updates[0].home_builds.map((b) => b.guid),
            [100],
        )
        assert.equal(updates[0].home_builds[0].crop_info.fruit_grow_water_num, 0)
        assert.equal(crop().fruit_grow_water_num, 0)
        assert.deepEqual(plan(), round, 'opening a water window cannot change sealed yield or maturity')
        assert.equal(
            game.tick(session.id, session).some((p) => p.id === syncId),
            false,
            'the consumed deadline does not scan/publish again',
        )
        call('FieldWater', { build_guid: 100 })
        call('WaterFinish', { build_guid: 100 })
        assert.equal(crop().fruit_grow_water_num, water[1], 'the second request fills the same fruit round again')
        assert.deepEqual(plan(), round)
        assert.equal(state().home.perennialCrops[100].cycle, 2)
        assert.equal(state().home.perennialWaterSchedule.next_at, 0, 'no water-only event is scheduled after maturity')
        store.flushPending()
        assert.equal(
            JSON.parse(sql().state).home.builds.find((b) => b.guid === 100).crop_info.fruit_grow_water_num,
            water[1],
        )
    } finally {
        store.close()
    }
})
