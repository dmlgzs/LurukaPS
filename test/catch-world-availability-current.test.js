import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { modelCommand } from './pet-model-fixture.js'

test('capture and creation share world availability while ordinary and reborn dynamic captures retain canonical receipts', () => {
    const config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000, rng: () => 0 })
    let seq = 1
    const call = (name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: e.id, seq: seq++, payload: protocol.encode(e.req, r) })
    }
    const read = (name, packets) => {
        const e = protocol.byName.get('CSProto' + name),
            p = packets.find((p) => p.id === e.id)
        assert(p, name)
        return protocol.decode(e.rsp, p.payload)
    }
    const state = () => store.load(session.id).state
    const snapshot = () => ({
        state: structuredClone(state()),
        sql: store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        pending: structuredClone([...store.pending]),
    })
    const uuid = (id) => ((3n << 56n) | BigInt(id)).toString(),
        cardId = 1000001
    const reserve = (label) =>
        read('CatchPetCard', call('CatchPetCard', { is_create: true, item_id: cardId, client_param: label })).catch_key
    const catchPet = (id, key) =>
        read('CatchPet', call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 }))
    const move = (pos) => {
        const values = pos.split('|').map((v) => Math.round(Number(v) * 100)),
            manager = state().player.group_mgrs.find((m) => m.type === 1),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control
        call('StateUpdate', {
            move_msg: {
                map_id: state().world.map_id,
                move: [{ uuid: hero, info: { pos: { x: values[0], y: values[1], z: values[2] }, angle: 0 } }],
            },
        })
    }
    try {
        call('EnterGame', { open_id: 'catch-world-source-current' })
        store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('GMCommand', modelCommand('give', [3, cardId, 4]))
        const hidden = uuid(600544)
        assert.equal(tables.find('worldmap_100', 600544).initStatus, 1)
        assert.throws(
            () => call('TryCreateWorldObj', { objs: [hidden] }),
            (e) => e.code === ErrorCode.InvalidTarget,
        )
        const beforeQuery = snapshot()
        assert.equal(
            read('KiboCatchProbability', call('KiboCatchProbability', { cardId, objId: hidden })).probability,
            0,
        )
        assert.deepEqual(snapshot(), beforeQuery, 'unavailable aim query remains read only')
        assert.deepEqual(
            read('SyncCatchPetInfo', call('GetCatchPetInfo', { tar_id: [hidden], day_weather: 1, reason: 1 })).pets,
            [],
        )
        assert.equal(state().petCatchPreviews?.[hidden], undefined)
        const blocked = reserve('1'),
            beforeBlocked = snapshot()
        assert.throws(
            () => catchPet(hidden, blocked),
            (e) => e.code === ErrorCode.CannotCatch,
        )
        assert.deepEqual(snapshot(), beforeBlocked, 'no card result, pet, retired actor or SQL change')
        call('CatchPetCard', { is_create: false, item_id: cardId, catch_key: blocked })
        call('CatchPetCard', { is_create: false, item_id: cardId, catch_key: blocked })
        assert.equal(state().petCatchCards[blocked].state, 'refunded')
        assert.equal(state().pets.length, 0)

        const ordinary = uuid(4500026),
            row = tables.find('worldmap_100', 4500026)
        move(row.position)
        call('TryCreateWorldObj', { objs: [ordinary] })
        assert.equal(
            read('KiboCatchProbability', call('KiboCatchProbability', { cardId, objId: ordinary })).probability,
            10000,
        )
        assert.equal(
            read('SyncCatchPetInfo', call('GetCatchPetInfo', { tar_id: [ordinary], day_weather: 1 })).pets.length,
            1,
        )
        const key = reserve('2'),
            caught = catchPet(ordinary, key)
        assert.equal(caught.success, true)
        assert.equal(catchPet(ordinary, key).guid, caught.guid)
        assert.equal(state().pets.length, 1)

        const runtime = game.rebornDoors,
            cycle = state().rebornDoors.current,
            selected = Object.values(state().rebornDoors.cycles[cycle].doors).find(
                (d) => runtime.engine.model().portals.get(d.portalKey).row.cityId === state().world.map_id,
            )
        assert(selected, 'one configured current-map portal must be selected')
        const portal = runtime.engine.model().portals.get(selected.portalKey)
        move(portal.row.position)
        const entered = call('EnterWorldMap', { map_id: portal.entry.cityId, point_id: portal.entry.id })
        call('MapLoadFinish')
        const current = runtime.engine.active(state()),
            container = read('WorldMapSync', entered).map_info.objs.find((o) => o.obj_id === current.identity.objectId),
            target = container.expand_data.battle_group.monsters[0].uid
        assert(current.identity.objectId >= 10000000)
        assert.equal(container.expand_data.dynamic_obj.source_type, 3)
        call('TryCreateWorldObj', { objs: [target] })
        assert.equal(
            read('KiboCatchProbability', call('KiboCatchProbability', { cardId, objId: target })).probability,
            10000,
        )
        assert.equal(
            read('SyncCatchPetInfo', call('GetCatchPetInfo', { tar_id: [target], day_weather: 1 })).pets.length,
            1,
        )
        const dynamicKey = reserve('3'),
            dynamic = catchPet(target, dynamicKey)
        assert.equal(dynamic.success, true)
        assert.equal(
            catchPet(target, dynamicKey).guid,
            dynamic.guid,
            'terminal door record does not invalidate its paid card receipt',
        )
        assert.equal(state().pets.length, 2)
    } finally {
        store.close()
    }
})
