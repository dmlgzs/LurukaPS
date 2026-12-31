import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { currentCaptureResult } from '../src/pet-capture-scope.js'
import { enemyDefinition } from '../src/enemy-state.js'
import {
    currentWeeklyRareCycle,
    prepareWeeklyRareKibo,
    recordWeeklyRareRetirement,
    weeklyRareKiboRows,
    weeklyRareDue,
    worldGameWeekday,
} from '../src/world-weekly-rare-kibo.js'
import { PetTrackingCatalog } from '../src/pet-tracking.js'
import { WorldObjectCatalog } from '../src/world-objects.js'

const tables = new Tables(configuration().tables)
const protocol = new Protocol(configuration().base)
const world = new WorldObjectCatalog(tables)
const mondayNoon = Math.floor(Date.UTC(2026, 11, 28, 4, 0, 0) / 1000)
const tuesdayNoon = mondayNoon + 86400
const thursdayNoon = mondayNoon + 3 * 86400
const mondayBeforeReset = Math.floor(Date.UTC(2026, 11, 27, 19, 0, 0) / 1000)

function pathPositions(pathId) {
    return tables
        .find('world_path_node', pathId)
        .pathNode.split('|')
        .map((part) => {
            const [x, y, z] = part.split('#').map(Number)
            return { x: Math.round(x * 100), y: Math.round(y * 100), z: Math.round(z * 100) }
        })
}
function onPath(pos, pathId) {
    return pathPositions(pathId).some((point) => point.x === pos.x && point.y === pos.y && point.z === pos.z)
}

test('weekly rare lookup loads only the requested world map and reuses its rows', () => {
    const scoped = new Tables(configuration().tables)
    const reads = []
    const get = scoped.get.bind(scoped)
    scoped.get = (name) => {
        if (name.startsWith('worldmap_')) reads.push(name)
        return get(name)
    }
    const first = weeklyRareKiboRows(scoped, 100)
    assert.equal(first[0].row.id, 200940)
    assert.equal(weeklyRareKiboRows(scoped, 100), first)
    assert.deepEqual(reads, ['worldmap_100'])
    assert.equal(weeklyRareKiboRows(scoped, 101)[0].row.id, 200281)
    assert.deepEqual(reads, ['worldmap_100', 'worldmap_101'])
})
test('weekly rare kibo calendar uses Monday/Thursday 04:00 UTC+8 cycles', () => {
    assert.equal(worldGameWeekday(tables, mondayNoon), 1)
    assert.equal(worldGameWeekday(tables, tuesdayNoon), 2)
    assert.equal(worldGameWeekday(tables, thursdayNoon), 4)
    assert.equal(worldGameWeekday(tables, mondayBeforeReset), 7)
    const rares = weeklyRareKiboRows(tables, 100)
    assert.equal(rares.length, 1)
    assert.equal(rares[0].row.id, 200940)
    assert.deepEqual(rares[0].rule.weekdays, [1, 4])
    assert.equal(weeklyRareKiboRows(tables, 101)[0].row.id, 200281)
    assert.equal(
        currentWeeklyRareCycle(tables, mondayNoon, [1, 4]),
        currentWeeklyRareCycle(tables, tuesdayNoon, [1, 4]),
    )
    assert.notEqual(
        currentWeeklyRareCycle(tables, mondayNoon, [1, 4]),
        currentWeeklyRareCycle(tables, thursdayNoon, [1, 4]),
    )
    assert.equal(
        currentWeeklyRareCycle(tables, mondayBeforeReset, [1, 4]),
        currentWeeklyRareCycle(tables, mondayBeforeReset - 86400, [1, 4]),
    )
})

function catchBeforeReset(t) {
    let now = thursdayNoon - 8 * 3600 - 5
    const store = new Store(':memory:')
    const game = new Game(protocol, store, tables, {
        clock: () => now,
        rng: () => 0,
    })
    const session = {}
    let seq = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state

    t.after(() => store.close())
    call('EnterGame', { open_id: 'rare-boundary' })
    store.transact(session.id, now, (s) => {
        qualifyCurrentCombatWorld(tables, s)
        fundCurrentCombatActors(tables, s)
        grantRewards(tables, s, [{ itemtype: 3, itemid: 1000001, itemnum: 1 }])
    })
    call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    call('MapLoadFinish')
    const pet = ((3n << 56n) | 200940n).toString(),
        rec = () => state().worldObjects['100:200940'],
        m = state().player.group_mgrs.find((r) => r.type === 1),
        hero = m.groups.find((r) => r.id === m.cur_group).control
    const move = () =>
        call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid: hero, info: { pos: rec().pos, angle: 0 } }] } })
    const mapupdates = (pk) =>
        pk
            .filter((p) => p.id === 9103)
            .map((p) => protocol.decode(protocol.byId.get(9103).rsp, p.payload))
            .filter((d) => d.map_info?.objs?.some((o) => o.obj_id === 200940))
    const read = (p, id) => protocol.decode(protocol.byId.get(id).rsp, p.find((x) => x.id === id).payload)
    move()
    call('TryCreateWorldObj', { objs: [pet] })
    call('GetCatchPetInfo', { tar_id: [pet], day_weather: state().world.weather })
    const key = read(
        call('CatchPetCard', { is_create: true, item_id: 1000001, client_param: '1' }),
        protocol.byName.get('CSProtoCatchPetCard').id,
    ).catch_key

    const caught = call('CatchPet', { tar_id: pet, item_id: 1000001, catch_key: key })
    assert.equal(read(caught, 10714).success, true)
    assert.deepEqual(mapupdates(caught), [])
    assert.equal(rec().active, false)
    return {
        call,
        state,
        game,
        session,
        pet,
        rec,
        read,
        mapupdates,
        move,
        hero,
        get now() {
            return now
        },
        advance(seconds) {
            now += seconds
        },
    }
}

test('weekly rollover waits for the live capture animation and then publishes the next life after its ACK', (t) => {
    const f = catchBeforeReset(t)
    const prior = f.state().combat.enemyActivations[f.pet].generation
    f.advance(5)
    const tick = () => f.game.tick(f.session.id, f.session)
    assert.deepEqual(f.mapupdates(tick()), [])
    assert.equal(f.state().combat.enemyActivations[f.pet].generation, prior)
    const finish = () => f.call('CatchPetPlayOver', { tar_id: f.pet })
    const packets = finish()
    assert.deepEqual(
        f.mapupdates(packets).map((row) => row.cmd),
        [4, 38],
    )
    const ids = packets.map((p) => p.id)
    assert(ids.indexOf(9103) < ids.indexOf(11224) && ids.indexOf(11224) < ids.lastIndexOf(9103))
    assert.equal(f.rec().active, true)
    assert.equal(currentCaptureResult(f.state(), f.pet), null)
    assert.deepEqual(f.mapupdates(finish()), [])
    assert.deepEqual(f.mapupdates(tick()), [])
})

test('weekly capture publishes the retired group only once after 11224', (t) => {
    const f = catchBeforeReset(t)
    const { call, state, game, session, pet, rec, mapupdates, move, hero } = f
    const finish = () => call('CatchPetPlayOver', { tar_id: pet })
    const frames = finish()
    const updates = mapupdates(frames)
    assert.deepEqual(
        updates.map((x) => x.cmd),
        [4],
    )
    const removed = updates[0].map_info.objs.find((row) => row.obj_id === 200940)
    assert.equal(removed.active, false)
    assert.equal(removed.complete, true)
    assert.equal(removed.expand_data.battle_group.monsters[0].hp, 0)
    assert(frames.findIndex((p) => p.id === 9103) < frames.findIndex((p) => p.id === 11224))
    assert.deepEqual(mapupdates(finish()), [])
    const oldGeneration = state().combat.enemyActivations[pet].generation
    const acquired = state().petCaptureResults[pet].guid
    assert(currentCaptureResult(state(), pet))
    f.advance(5)
    const tick = () => game.tick(session.id, session)
    const encode = protocol.encode
    try {
        protocol.encode = function (type, v, ...args) {
            if (
                type === protocol.byId.get(9103).rsp &&
                v.cmd === 38 &&
                v.map_info?.objs?.some((o) => o.obj_id === 200940)
            )
                throw Error('weekly-refresh-encode')
            return encode.call(this, type, v, ...args)
        }
        assert.throws(tick, /weekly-refresh-encode/)
        assert.equal(rec().active, false)
        assert.equal(state().combat.enemyActivations[pet].generation, oldGeneration)
    } finally {
        protocol.encode = encode
    }
    const refreshed = tick()
    assert.deepEqual(
        mapupdates(refreshed).map((p) => p.cmd),
        [38],
    )
    assert.equal(rec().active, true)
    assert(state().combat.enemyActivations[pet].generation > oldGeneration)
    assert.equal(currentCaptureResult(state(), pet), null)
    assert(state().pets.some((p) => p.guid === acquired))
    assert.equal(state().petCaptureResults[pet].guid, acquired)
    assert.deepEqual(
        new PetTrackingCatalog(tables, world).targets(state(), 500220, f.now).find((o) => o.obj_id === 200940)?.pos,
        rec().pos,
    )
    assert.deepEqual(mapupdates(tick()), [])
    move()
    call('TryCreateWorldObj', { objs: [pet] })
    const target = enemyDefinition(tables, state(), pet)
    f.advance(1)
    const defeat = call('BattleInfoReduce', {
        base_time: String(f.now * 1000),
        uint64_dic: [hero, pet],
        battle_info: [
            {
                hurt_info: {
                    from_id: '1',
                    tar_id: '2',
                    hp_change: -target.max_hp,
                    dmg_inc_id: 1,
                    verify_info: { op_time: '0' },
                },
            },
        ],
    })
    assert.deepEqual(
        mapupdates(defeat).map((p) => p.cmd),
        [4],
    )
    assert.equal(rec().active, false)
})

test('map sync hides locked rare kibo, then keeps one random Monday spawn until catch or Thursday', () => {
    let now = mondayNoon
    const store = new Store(':memory:')
    const game = new Game(protocol, store, tables, {
        clock: () => now,
        rng: (max) => (Number.isInteger(max) && max > 2 ? 2 : 0),
    })
    const session = {}
    let seq = 1
    const call = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
    }
    const state = () => store.load(session.id).state
    try {
        call('EnterGame', { open_id: 'weekly-rare-kibo' })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const locked = state().worldObjects['100:200940']
        assert.equal(locked.active, false)
        store.transact(session.id, now, (s) => qualifyCurrentCombatWorld(tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const first = state().worldObjects['100:200940']
        assert.equal(first.active, true)
        assert.equal(first.claims.weekly_rare_kibo.point, 2)
        assert.deepEqual(first.pos, pathPositions(100099)[2])
        assert.equal(onPath(first.pos, 100099), true)
        assert.notDeepEqual(first.pos, world.object(100, 200940).pos)
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        assert.deepEqual(state().worldObjects['100:200940'].pos, first.pos)
        now = tuesdayNoon
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        assert.equal(state().worldObjects['100:200940'].active, true)
        assert.deepEqual(state().worldObjects['100:200940'].pos, first.pos)
        const rareId = ((3n << 56n) | 200940n).toString()
        const manager = state().player.group_mgrs.find((m) => m.type === 1)
        const control = manager.groups.find((g) => g.id === manager.cur_group).control
        call('StateUpdate', {
            move_msg: { map_id: 100, move: [{ uuid: control, info: { pos: first.pos, angle: 0 } }] },
        })
        call('TryCreateWorldObj', { objs: [rareId] })
        store.transact(session.id, now, (s) => {
            recordWeeklyRareRetirement(tables, s, { uuid: rareId, hp: 0, alive_state: 1, captured: true }, now)
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        assert.equal(state().worldObjects['100:200940'].active, false)
        now = thursdayNoon
        game.rng = (max) => (Number.isInteger(max) && max > 5 ? 5 : 0)
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const next = state().worldObjects['100:200940']
        assert.equal(next.active, true)
        assert.equal(next.claims.weekly_rare_kibo.point, 5)
        assert.deepEqual(next.pos, pathPositions(100099)[5])
        const tracking = new PetTrackingCatalog(tables, world)
        const found = tracking.targets(state(), 500220, now).find((row) => row.obj_id === 200940)
        assert(found)
        assert.deepEqual(found.pos, next.pos)
        assert.notDeepEqual(found.pos, world.object(100, 200940).pos)
    } finally {
        store.close()
    }
})

test('prepareWeeklyRareKibo writes the Frillian rare spawn on map 101 after unlock', () => {
    const state = {
        world: { map_id: 101 },
        tasks: [],
        taskRecords: [{ task_id: 106002, count: 1, time: 1 }],
        worldObjects: {},
    }
    const changed = prepareWeeklyRareKibo({
        tables,
        state,
        now: mondayNoon,
        randomInt: () => 1,
        push: () => {},
    })
    assert.equal(changed, true)
    const record = state.worldObjects['101:200281']
    assert.equal(record.active, true)
    assert.deepEqual(record.pos, pathPositions(101031)[1])
    const root = weeklyRareKiboRows(tables, 101)[0].root
    const battle = (state.combat = {
        map_id: 101,
        entities: {},
        hatred: { objects: {}, players: { 1: { target_obj_ids: [root] } } },
    })
    const context = { tables, state, now: thursdayNoon, randomInt: () => assert.fail('busy spawn rerolled') }
    assert.equal(weeklyRareDue(tables, state, thursdayNoon), false)
    assert.equal(prepareWeeklyRareKibo(context), false)
    battle.hatred.players = {}
    battle.entities[root] = { catch_finish_pending: true }
    assert.equal(weeklyRareDue(tables, state, thursdayNoon), false)
    assert.equal(prepareWeeklyRareKibo(context), false)
    assert.equal(state.worldObjects['101:200281'], record)
})
