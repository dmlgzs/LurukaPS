import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { Game } from '../src/game.js'
import { validatePlacement } from '../src/home-grid.js'
import { addHomeBuildings, ensureHome } from '../src/home.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    skip = tables.get('home_grade_attribute').length ? false : 'the loaded tables have no main house'
const TILE = 120841

function harness(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-hall-'))
    const store = new Store(path.join(dir, 'player.sqlite')),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let session = {},
        seq = 1
    t.after(() => {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    const read = (packets, id) =>
        packets.filter((p) => p.id === id).map((p) => protocol.decode(protocol.byId.get(id).rsp, p.payload))
    const f = {
        read,
        call(name, request = {}) {
            const entry = protocol.byName.get('CSProto' + name)
            return (f.packets = game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0),
            }))
        },
        reply: (name, request) =>
            read(f.call('HomeHall' + name, request), protocol.byName.get('CSProtoHomeHall' + name).id)[0],
        sync: () => read(f.packets, 7704).at(-1),
        login() {
            session = {}
            return f.call('EnterGame', { open_id: 'hall' })
        },
        tick: () => (f.packets = game.tick(session.id, session) ?? []),
        state: () => store.load(session.id).state,
        edit: (fn) => store.transact(session.id, 0, fn),
        stock: (id) => f.state().home.inventory.find((row) => row.build_id === id),
        // Stage 2 follows one node of task 400001.
        start(stage = 2) {
            f.login()
            f.edit((s) => {
                ensureHome(tables, s)
                if (stage === 2)
                    tables.cache.set(
                        'home_stage',
                        tables.get('home_stage').map((row) => ({ ...row, unlockCondition: '2004#1' })),
                    )
                ensureHome(tables, s)
            })
            f.login()
        },
    }
    return f
}
const object = (config_id, zone_id, extra = {}) => ({
    config_id,
    zone_id,
    space_id: 1,
    position: { x: -90, y: 100, z: 1 },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
    ...extra,
})

test('a home without its second stage or the 1.1 tables has no main house', (t) => {
    const f = harness(t)
    f.start(1)
    assert.deepEqual(f.read(f.login(), 7704), [])
    assert.deepEqual(f.read(f.tick(), 7704), [])
    assert.equal(f.state().homeHall, undefined)
    assert.throws(() => f.call('HomeHallEditMode', { operate_type: 1 }), { code: ErrorCode.HomeHallOperateInvalid })
})

test('the second stage grants and places the default layout once', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    const layout = tables.get('home_decoration_iocation2')
    const sync = f.sync()
    assert.deepEqual([sync.is_full, sync.use_hall_id, sync.current_load], [true, 2, '4340'])
    assert.equal(sync.hall_space_info[0].home_hall_objects.length, layout.length)
    const tiles = layout.filter((row) => row.homebuildingid === TILE).length
    const { total_num, used_num } = f.stock(TILE)
    assert.deepEqual([total_num, used_num], [tiles, tiles])
    assert.equal(
        f.state().home.shortcuts.some((bar) => bar.item_id.includes(TILE)),
        false,
    )
    assert.deepEqual(f.read(f.tick(), 7704), [])
    f.login()
    assert.deepEqual(f.sync().hall_space_info, sync.hall_space_info)
    assert.equal(f.stock(TILE).total_num, tiles)
})

test('editing confirms its number, shares the stock and removes whole families', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    const count = f.state().homeHall.objects.length
    assert.equal(f.reply('Operate', { operate_type: 1 }).err_code, ErrorCode.HomeHallEditModeRequired)
    assert.equal(f.reply('EditMode', { operate_type: 1 }).success, true)

    const lamp = 30051
    f.edit((s) => addHomeBuildings(tables, s, lamp, 2))
    assert.equal(f.reply('Operate', { operate_type: 1, custom_no: 7, objects: [object(lamp, 1)] }).err_code, 0)
    const [added] = f.sync().hall_space_info[0].home_hall_objects
    assert.deepEqual(f.sync().hall_space_info[0].home_hall_custom_nos, [7])
    assert.deepEqual([f.sync().is_full, added.config_id], [false, lamp])
    f.reply('Operate', { operate_type: 1, custom_no: 8, objects: [object(lamp, 2, { parent_id: added.server_guid })] })
    const [child] = f.sync().hall_space_info[0].home_hall_objects
    assert.equal(f.stock(lamp).used_num, 2)

    // A refusal keeps its operation type and replaces the client's list.
    const none = f.reply('Operate', { operate_type: 1, custom_no: 9, objects: [object(lamp, 1)] })
    assert.deepEqual(none, { operate_type: 1, err_code: ErrorCode.HomeHallOperateInvalid })
    assert.equal(f.sync().is_full, true)
    assert.equal(f.stock(lamp).used_num, 2)
    const refuse = (request, code) => {
        const before = f.state()
        assert.equal(f.reply('Operate', request).err_code, code)
        assert.deepEqual(f.state().homeHall, before.homeHall)
        assert.deepEqual(f.state().home.inventory, before.home.inventory)
    }
    refuse({ operate_type: 1, objects: [object(TILE, 4)] }, ErrorCode.HomeHallOperateInvalid)
    refuse({ operate_type: 2, objects: [object(lamp, 1, { server_guid: '9999' })] }, ErrorCode.HomeHallObjectNotFound)
    refuse(
        {
            operate_type: 2,
            objects: [object(lamp, 1, { server_guid: added.server_guid, parent_id: child.server_guid })],
        },
        ErrorCode.HomeHallOperateInvalid,
    )
    refuse({ operate_type: 1, objects: [object(lamp, 1, { space_id: 2 })] }, ErrorCode.HomeHallEditSpaceInvalid)

    f.reply('Operate', {
        operate_type: 2,
        custom_no: 10,
        objects: [object(lamp, 1, { server_guid: added.server_guid, position: { x: -80, y: 100, z: 2 } })],
    })
    assert.deepEqual(f.sync().hall_space_info[0].home_hall_objects[0].position, { x: -80, y: 100, z: 2 })
    f.reply('Operate', {
        operate_type: 3,
        custom_no: 11,
        objects: [{ server_guid: added.server_guid, config_id: lamp }],
    })
    assert.deepEqual(f.sync().hall_space_info[0].del_home_hall_objects, [added.server_guid, child.server_guid])
    assert.deepEqual([f.stock(lamp).used_num, f.state().homeHall.objects.length], [0, count])

    // A new connection starts outside edit mode.
    f.login()
    assert.equal(f.reply('Operate', { operate_type: 1 }).err_code, ErrorCode.HomeHallEditModeRequired)
})

test('the load limit, clearing and a partial reset keep the stock exact', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    f.reply('EditMode', { operate_type: 1 })
    const lamp = 30051,
        cost = tables.find('home_object', tables.find('home_building', lamp).objId).loadCost,
        fits = Math.floor((5000 - 4340) / cost)
    f.edit((s) => addHomeBuildings(tables, s, lamp, fits + 1))
    const many = (n) => Array.from({ length: n }, () => object(lamp, 1))
    assert.equal(f.reply('Operate', { operate_type: 1, objects: many(fits + 1) }).err_code, ErrorCode.HomeHallLoadLimit)
    assert.equal(f.reply('Operate', { operate_type: 1, objects: many(fits) }).err_code, 0)

    assert.throws(() => f.call('HomeHallClear', { space_id: 3 }), { code: ErrorCode.HomeHallEditSpaceInvalid })
    f.reply('Clear', { space_id: 1 })
    assert.deepEqual([f.sync().is_full, f.sync().current_load], [true, '0'])
    assert.equal(f.sync().hall_space_info.length, 1)
    assert.deepEqual([f.stock(TILE).used_num, f.stock(lamp).used_num], [0, 0])

    // Five pieces standing outdoors cannot return to the default layout.
    const tiles = f.stock(TILE).total_num
    f.edit((s) => {
        s.home.inventory = s.home.inventory.map((row) => (row.build_id === TILE ? { ...row, used_num: 5 } : row))
    })
    f.reply('Reset', { space_id: 1 })
    assert.equal(f.state().homeHall.objects.filter((row) => row.config === TILE).length, tiles - 5)
    assert.equal(f.stock(TILE).used_num, tiles)
})

test('indoor furniture and a full building area are refused outdoors', { skip }, (t) => {
    const f = harness(t)
    f.start()
    const state = f.state(),
        spot = state.home.builds[0],
        place = (id, guid) => () => validatePlacement(tables, state, id, spot.locate, guid)
    assert.throws(place(120601, spot.guid), { code: ErrorCode.HomeBuildCannotLocate })
    const full = Array.from({ length: 200 }, (_, i) => ({ ...spot, guid: 1000 + i, locate: { block_id: -1 } }))
    state.home.builds = [...full.slice(0, 200)]
    const heavy = tables
        .get('home_building')
        .filter((row) => String(row.place).includes('1'))
        .sort(
            (a, b) =>
                (tables.find('home_object', b.objId)?.loadCost ?? 0) -
                (tables.find('home_object', a.objId)?.loadCost ?? 0),
        )[0].id
    state.home.builds = full.map((build) => ({ ...build, build_id: heavy }))
    assert.throws(place(spot.build_id, 0), { code: ErrorCode.HomeBuildLoadLimit })
    // Moving a building that already stands there stays possible.
    state.home.builds.push(spot)
    place(spot.build_id, spot.guid)()
})

test('an imported stock that already counts indoor furniture is laid out without a second grant', { skip }, (t) => {
    const f = harness(t)
    f.start()
    f.tick()
    const { total_num } = f.stock(TILE)
    // The import replaces the stock and drops the former layout.
    f.edit((s) => {
        delete s.homeHall
        s.home.inventory = s.home.inventory.map((row) =>
            row.build_id === TILE ? { ...row, total_num: 10, used_num: 4 } : row,
        )
    })
    f.tick()
    assert.deepEqual([f.stock(TILE).total_num, f.stock(TILE).used_num], [10, 10])
    assert.equal(f.state().homeHall.objects.filter((row) => row.config === TILE).length, 10)
    assert.ok(total_num > 10)
})
