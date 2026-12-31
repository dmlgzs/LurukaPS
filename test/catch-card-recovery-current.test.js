import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { catchCardRecoveryRate } from '../src/pet-catch-policy.js'
import { registerPetCatch } from '../src/handlers/pet-catch.js'
import { addItems } from '../src/inventory.js'

test('11223 checks only in-flight keys after one cold lookup and detects an allocator change', () => {
    const f = petModelFixture('pending-card-lookup')
    try {
        const state = structuredClone(f.state()),
            item_id = 1000001,
            projection = new Map()
        addItems(state, [{ itemid: item_id, itemnum: 8 }])
        const cards = {}
        for (let key = 1; key <= 2048; key++) cards[key] = { item_id, state: 'failed', client_param: String(key) }
        cards[2049] = { item_id, state: 'reserved', client_param: '9007199254740993' }
        let scans = 0
        state.petCatchCards = new Proxy(cards, {
            ownKeys(value) {
                scans++
                return Reflect.ownKeys(value)
            },
        })
        state.nextCatchKey = 2050
        let handle
        registerPetCatch((name, fn) => {
            if (name === 'CatchPetCard') handle = fn
        })
        const c = {
            state,
            tables: f.tables,
            now: 1800000000,
            stageProjection: (k, v) => projection.set(k, v),
            readProjection: (k) => projection.get(k),
        }
        const reserve = (client_param) => handle(c, { client_param, item_id, is_create: true }).catch_key
        assert.equal(reserve('9007199254740992'), 2050)
        assert.equal(scans, 1)
        assert.equal(reserve('9007199254740993'), 2049)
        assert.equal(reserve('9007199254740992'), 2050)
        assert.notEqual(reserve('0'), reserve('0'))
        handle(c, { item_id, catch_key: 2050, is_create: false })
        assert.equal(reserve('9007199254740992'), 2053)
        assert.equal(scans, 1)
        cards[2054] = { item_id, state: 'reserved', client_param: '808' }
        state.nextCatchKey = 2055
        assert.equal(reserve('808'), 2054)
        assert.equal(scans, 2)
    } finally {
        f.store.close()
    }
})

test('10714 card recovery uses the highest learned rate once per paid hit on failure and success', () => {
    const f = petModelFixture('paid-card-recovery')
    const { call, tables, game, protocol, session, store, state } = f
    const read = (packets, id) => protocol.decode(protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
    const item_id = 1000001,
        objectId = 200940,
        tar_id = ((3n << 56n) | BigInt(objectId)).toString()
    const stock = () =>
        state()
            .player.sbag_infos.items.filter((r) => r.itemid === item_id)
            .reduce((n, r) => n + r.itemnum, 0)
    const reserve = (client_param) =>
        read(call('CatchPetCard', { item_id, client_param, is_create: true }), 11223).catch_key
    const cancel = (catch_key) => read(call('CatchPetCard', { item_id, catch_key, is_create: false }), 11223)
    const hit = (catch_key) => call('CatchPet', { tar_id, catch_key, item_id, day_weather: 1 })
    const draws = []
    const encode = protocol.encode.bind(protocol)
    try {
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.home.technology.levels[30055] = { level: 1, lastTime: 0 }
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        call('GMCommand', modelCommand('give', [3, item_id, 5]))
        const mgr = state().player.group_mgrs.find((r) => r.type === 1)
        const uuid = mgr.groups.find((g) => g.id === mgr.cur_group).control
        const [x, y, z] = tables
            .find('worldmap_100', objectId)
            .position.split('|')
            .map((v) => Math.round(Number(v) * 100))
        call('StateUpdate', { move_msg: { map_id: 100, move: [{ uuid, info: { pos: { x, y, z }, angle: 0 } }] } })
        call('TryCreateWorldObj', { objs: [tar_id] })
        call('GetCatchPetInfo', { tar_id: [tar_id], day_weather: 1, reason: 1 })
        game.rng = (max) => {
            assert.equal(max, 10000)
            assert.ok(draws.length, 'unexpected catch or recovery roll')
            return draws.shift()
        }
        const before = stock()
        assert.equal(catchCardRecoveryRate(tables, state(), 1000009), 500)
        assert.equal(catchCardRecoveryRate(tables, state(), 1000091), 0)
        const chance = read(call('KiboCatchProbability', { cardId: item_id, objId: tar_id }), 11914).probability
        assert.ok(chance > 0 && chance < 10000)
        const snapshot = game.activities.snapshot
        let directories = 0
        game.activities.snapshot = function (...args) {
            directories++
            return snapshot.apply(this, args)
        }
        const unused = reserve('1')
        assert.equal(cancel(unused).item_id, item_id)
        assert.equal(cancel(unused).item_id, 0)
        assert.equal(stock(), before)
        const first = reserve('2')
        assert.equal(stock(), before - 1)
        assert.deepEqual(
            session.requestProjections.get('capture.pending').entries.map((x) => x.key),
            [first],
        )
        const pending = structuredClone(state())
        draws.push(9999, 499)
        try {
            protocol.encode = (type, ...args) => {
                if (type === protocol.byId.get(10714).rsp) throw Error('recovery-ack-failed')
                return encode(type, ...args)
            }
            assert.throws(() => hit(first), /recovery-ack-failed/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(state(), pending)
        assert.deepEqual(
            session.requestProjections.get('capture.pending').entries.map((x) => x.key),
            [first],
        )
        assert.equal(reserve('2'), first)
        assert.equal(stock(), before - 1)
        assert.deepEqual(draws, [])
        draws.push(9999, 499)
        const packets = hit(first),
            failed = read(packets, 10714)
        assert.equal(failed.success, false)
        assert.equal(stock(), before)
        assert.ok(
            packets.findIndex((p) => p.id === 5008) >= 0 &&
                packets.findIndex((p) => p.id === 5008) < packets.findIndex((p) => p.id === 10714),
        )
        assert.deepEqual(
            failed.rewards.rewards.map((r) => [r.itemtype, r.itemid, r.itemnum]),
            [[3, item_id, 1]],
        )
        assert.equal(state().petCatchCards[first].state, 'failed')
        assert.equal(state().petCatchCards[first].result.recycled, true)
        assert.deepEqual(
            session.requestProjections.get('capture.pending').entries.map((x) => x.key),
            [],
        )
        assert.deepEqual(read(hit(first), 10714).rewards.rewards, [])
        assert.equal(cancel(first).item_id, 0)
        assert.equal(stock(), before)
        store.transact(session.id, 0, (s) => {
            s.home.technology.levels[33059] = { level: 1, lastTime: 0 }
        })
        const second = reserve('3')
        draws.push(9999, 1000)
        assert.deepEqual(read(hit(second), 10714).rewards.rewards, [], 'the two bonuses do not add to 15%')
        assert.equal(stock(), before - 1)
        const third = reserve('4')
        draws.push(0, 999)
        // A successful catch also settles the independent world drop pools.
        // Keep strict draws for the catch and recovery, and on replay.
        const catchRoll = game.rng
        game.rng = (max) => (draws.length ? catchRoll(max) : 0)
        assert.equal(directories, 0, 'reservations, refunds and failed hits do not rebuild the activity directory')
        const successful = hit(third)
        const success = read(successful, 10714)
        assert.equal(directories, 1)
        assert(
            successful.some((p) => p.id === 10400),
            'publish survey and handbook progress on a fresh catch',
        )
        game.rng = catchRoll
        assert.deepEqual(draws, [])
        assert.ok(success.success)
        assert.deepEqual(
            session.requestProjections.get('capture.pending').entries.map((x) => x.key),
            [],
        )
        assert.deepEqual(
            success.rewards.rewards.map((r) => r.itemtype),
            [5, 3],
        )
        assert.equal(success.rewards.rewards[1].itemid, item_id)
        assert.equal(state().pets.find((p) => p.guid === success.guid).catch_item, item_id)
        assert.deepEqual(read(hit(third), 10714).rewards.rewards, [])
        call('CatchPetPlayOver', { tar_id })
        assert.equal(directories, 1, 'replays and animation completion are not new catches')
        assert.equal(stock(), before - 1)
        assert.deepEqual(draws, [])
    } finally {
        store.close()
    }
})
