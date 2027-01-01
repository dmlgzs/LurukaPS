import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { addItems } from '../src/inventory.js'
import { ErrorCode } from '../src/error-codes.js'
import { astraxiomPickupReward, astraxiomStageLimit, astraxiomSnapshot, registerAstraxiom } from '../src/astraxiom.js'

test('9148 separates pickup-only maps from 9149 submission tracks', () => {
    const tables = new Tables(configuration().tables)
    const regions = tables.get('explore_oculus_area')
    const get = tables.get.bind(tables)
    const extra = { id: 999, regionid: 99999, reward: regions[0].reward }
    tables.get = (name) => (name === 'explore_oculus_area' ? [...regions, extra] : get(name))
    assert.deepEqual(astraxiomPickupReward(tables, extra.regionid), astraxiomPickupReward(tables, regions[0].regionid))
    assert.equal(astraxiomStageLimit(tables, extra.regionid), 0)
    assert(!astraxiomSnapshot(tables, {}).areas.some((row) => row.area_id === extra.regionid))
    let submit
    registerAstraxiom((name, handler) => {
        if (name === 'OculusSubmit') submit = handler
    })
    assert.throws(() => submit({ tables, state: {} }, { area_id: extra.regionid, count: 1 }), {
        code: ErrorCode.OculusInvalidStage,
    })
})

test('current9149 spends regional Astraxiom items, settles crossed stages once and restores9148 after a private database restart', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-astraxiom-')),
        file = path.join(directory, 'case.sqlite'),
        config = configuration(),
        tables = new Tables(config.tables),
        protocol = new Protocol(config.base),
        now = 1800000000
    let store,
        game,
        session = {},
        sequence = 1
    const build = () => {
            store = new Store(file)
            game = new Game(protocol, store, tables, { clock: () => now })
        },
        state = () => store.load(session.id).state,
        call = (name, data) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, data) })
        },
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        area = (packets) => decode(packets.find((packet) => packet.id === 9149)).area,
        count = (id) =>
            state()
                .player.sbag_infos.items.filter((item) => item.itemid === id && !item.deadtime)
                .reduce((sum, item) => sum + item.itemnum, 0),
        submit = (area_id, quantity) => call('OculusSubmit', { area_id, count: quantity }),
        enter = () => call('EnterGame', { open_id: 'solo-current-astraxiom' })
    try {
        build()
        const first = enter()
        assert.deepEqual(decode(first.find((packet) => packet.id === 9148)).areas, [
            { area_id: 100, submitted_count: 0, claimed_stage: 0 },
            { area_id: 101, submitted_count: 0, claimed_stage: 0 },
        ])
        const id = session.id,
            empty = state()
        assert.throws(
            () => submit(1, 1),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => submit(101, 1),
            (error) => error.code === ErrorCode.OculusNotEnough,
        )
        assert.deepEqual(state(), empty)
        store.transact(id, 0, (draft) => {
            addItems(draft, [
                { itemid: 100013, itemnum: 56 },
                { itemid: 100014, itemnum: 2 },
            ])
        })
        const oldDiamond = state().player.basic_info.diamond,
            oldGold = state().player.basic_info.gold,
            old1000008 = count(1000008),
            old400002 = count(400002),
            old1100026 = count(1100026)
        const partial = submit(100, 1)
        assert.deepEqual(area(partial), { area_id: 100, submitted_count: 1, claimed_stage: 0 })
        assert.equal(count(100013), 55)
        assert.equal(state().player.basic_info.diamond, oldDiamond)
        assert.equal(state().player.basic_info.gold, oldGold)
        const syncIndex = partial.findIndex((packet) => packet.id === protocol.byName.get('CSProtoSyncPlayerData').id),
            ackIndex = partial.findIndex((packet) => packet.id === 9149),
            player = decode(partial[syncIndex])
        assert(syncIndex >= 0 && syncIndex < ackIndex, 'Inventory must be ready when the page handles the response')
        assert.equal(player.group_mgrs.length, 0)
        assert.equal(player.heros_info, undefined)
        const before = state(),
            encoder = protocol.encode
        try {
            protocol.encode = function (type, data, ...args) {
                if (type === 'cs.SCOculusSubmitRsp') throw Error('injected-astraxiom-response')
                return encoder.call(this, type, data, ...args)
            }
            assert.throws(() => submit(100, 6), /injected-astraxiom-response/)
        } finally {
            protocol.encode = encoder
        }
        assert.deepEqual(state(), before, 'A response failure must roll back cost, rewards and claimed-stage receipt')
        assert.deepEqual(area(submit(100, 6)), { area_id: 100, submitted_count: 7, claimed_stage: 2 })
        assert.equal(count(100013), 49)
        assert.equal(state().player.basic_info.diamond, oldDiamond + 50)
        assert.equal(state().player.basic_info.gold, oldGold + 10000)
        assert.equal(count(1000008), old1000008 + 10)
        assert.equal(count(400002), old400002 + 5)
        assert.deepEqual(area(submit(101, 2)), { area_id: 101, submitted_count: 2, claimed_stage: 0 })
        assert.equal(count(100014), 0)
        assert.equal(count(100013), 49)
        store.close()
        store = null
        session = {}
        build()
        const restored = enter()
        assert.equal(session.id, id)
        assert.deepEqual(decode(restored.find((packet) => packet.id === 9148)).areas, [
            { area_id: 100, submitted_count: 7, claimed_stage: 2 },
            { area_id: 101, submitted_count: 2, claimed_stage: 0 },
        ])
        const restoredState = state()
        assert.throws(
            () => submit(100, 50),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.throws(
            () => submit(100, 0),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        assert.deepEqual(state(), restoredState)
        assert.deepEqual(area(submit(100, 49)), { area_id: 100, submitted_count: 56, claimed_stage: 10 })
        assert.equal(count(100013), 0)
        assert.equal(state().player.basic_info.diamond, oldDiamond + 250)
        assert.equal(state().player.basic_info.gold, oldGold + 75000)
        assert.equal(count(1100026), old1100026 + 1)
        const full = state()
        assert.throws(
            () => submit(100, 1),
            (error) => error.code === ErrorCode.OculusAlreadyClaimed,
        )
        assert.deepEqual(state(), full, 'A terminal retry must not debit or grant the same rewards again')
        store.transact(id, 0, (draft) => {
            draft.astraxiom.regions[100].claimed_stage = 9
        })
        const damaged = state()
        assert.throws(
            () => submit(100, 1),
            (error) => error.code === ErrorCode.GameConfig,
        )
        assert.deepEqual(state(), damaged, 'Do not auto-grant a stage from a damaged receipt')
    } finally {
        store?.close()
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()))
        assert(path.basename(directory).startsWith('lurukaps-astraxiom-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
