import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import {
    currentWeeklyRareCycle,
    prepareWeeklyRareKibo,
    recordWeeklyRareRetirement,
    weeklyRareKiboRows,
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

test('weekly capture publishes the retired group only once after 11224', (t) => {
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
})
