import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { dormBackground } from '../src/home-dorm.js'
import { worldCondition } from '../src/handlers/world-objects.js'
import { worldSearchVisible } from '../src/world-search-visible.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)

test('2010 scans each default clock table once without caching the player hour', () => {
    const game = tables.get('game')
    let visits = 0
    let source = new Proxy(game, {
        get(rows, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) visits++
            return rows[key]
        },
    })
    const lookup = { get: () => source }
    const state = { world: { world_time: 0 }, player: { basic_info: {} } }
    const day = () => worldCondition('2010#6#18', state, lookup)
    assert.equal(day(), true)
    assert.equal(worldCondition('2010#18#6', state, lookup), false)
    assert.equal(visits, game.length)
    state.world.world_time = 2001
    assert.equal(day(), false)
    state.world.world_time = 0
    source = [{ title: 'WORLD_DEFAULT_TIME', value: '1800' }]
    assert.equal(day(), false)
    source.push({ ...source[0] })
    assert.throws(day, { code: ErrorCode.GameConfig })
})

test('current2001 clock selects20h dorm night, controls configured NPC hours, and survives cold-login projection atomically', () => {
    const store = new Store(':memory:', { flushIntervalMs: 60000 }),
        game = new Game(protocol, store, tables, { clock: () => 1800000000 }),
        session = {}
    let seq = 1
    const call = (name, data = {}, who = session) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(who, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
    }
    const saved = () => store.load(session.id).state
    const database = () => savedRow(store, session.id)
    try {
        call('EnterGame', { open_id: 'current-world-clock' })
        store.transact(session.id, 0, (state) => {
            // Qualified, owned current hero and placed dormitory; no story replay.
            state.tasks = []
            state.taskRecords = tables.get('task').map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            if (!state.player.heros_info.heros.some((hero) => hero.conf_id === 101010))
                grantRewards(tables, state, [{ itemtype: 1, itemid: 101010, itemnum: 1 }])
            state.home.builds.push({
                guid: 22,
                build_id: 50011,
                build_type: 5,
                status: 1,
                locate: { block_id: 101, anchor: 7405623, direction: 0 },
            })
            state.home.inventory.push({ build_id: 50011, total_num: 1, used_num: 1, unlock: true })
        })
        const actor = saved().player.heros_info.heros.find((hero) => hero.conf_id === 101010)
        call('HomeDormCheckIn', { build_guid: 22, dorm_index: 1, hero_in: actor.guid, hero_out: '0' })
        call('EnterHome')
        call('WorldTimeSync', { world_time: 2001 })
        const background = dormBackground(tables, saved(), actor)
        call('HomeDormEnter', { build_guid: 22, hero_id: actor.guid })
        assert.equal(saved().world.map_id, background.night_sceneid, 'wire2001 is20h, not8h')
        assert.equal(saved().player.basic_info.world_time, 2001)
        const row = tables.find('worldmap_100', 400075)
        assert.equal(row.appearCond, '2010#6#18')
        assert.equal(worldSearchVisible(row, undefined, saved(), { tables }), false)
        const atHour = (wire) => ({ ...saved(), world: { ...saved().world, world_time: wire } })
        assert.equal(worldSearchVisible(row, undefined, atHour(601), { tables }), true, '6h is included')
        assert.equal(worldSearchVisible(row, undefined, atHour(1801), { tables }), false, '18h is excluded')
        const unset = {
            ...saved(),
            world: { ...saved().world, world_time: 0 },
            player: { ...saved().player, basic_info: { ...saved().player.basic_info, world_time: 0 } },
        }
        assert.equal(worldCondition('2010#14#16', unset, tables), true, 'current WORLD_DEFAULT_TIME1500 is15h')

        // Existing saves already retain the positive raw world clock but omit
        // PlayerBasicInfo.field28. Cold login must restore that exact wire value.
        store.transact(session.id, 0, (state) => {
            delete state.player.basic_info.world_time
        })
        store.flushPending()
        const before = structuredClone(saved()),
            dbBefore = database(),
            playerEntry = protocol.byName.get('CSProtoSyncPlayerData'),
            enterEntry = protocol.byName.get('CSProtoEnterGame'),
            originalEncode = protocol.encode
        protocol.encode = function (name, data) {
            if (name === enterEntry.rsp && data.data?.basic_info?.world_time === 2001)
                throw new Error('injected clock login projection failure')
            return originalEncode.call(this, name, data)
        }
        try {
            assert.throws(() => call('EnterGame', { open_id: 'current-world-clock' }, {}), /injected clock login/)
        } finally {
            protocol.encode = originalEncode
        }
        assert.deepEqual(saved(), before)
        assert.deepEqual(database(), dbBefore)
        const login = call('EnterGame', { open_id: 'current-world-clock' }, {})
        const playerFrames = login.filter(
            (packet) => packet.id === playerEntry.id || packet.id === protocol.byName.get('CSProtoEnterGame').id,
        )
        assert.ok(
            playerFrames.some((packet) => {
                const entry = protocol.byId.get(packet.id)
                const decoded = protocol.decode(entry.rsp, packet.payload)
                return (decoded.basic_info ?? decoded.data?.basic_info)?.world_time === 2001
            }),
        )
        assert.equal(saved().world.world_time, 2001)
        assert.equal(saved().player.basic_info.world_time, 2001)
        call('WorldTimeSync', { world_time: 0 })
        assert.equal(saved().world.world_time, 2001, 'unset input must not erase a positive clock')
        assert.equal(saved().player.basic_info.world_time, 2001)
        assert.throws(
            () => call('WorldTimeSync'),
            (error) => error.code === ErrorCode.ReqParamsError,
        )
        store.flushPending()
        assert.equal(JSON.parse(database().state).player.basic_info.world_time, 2001)
    } finally {
        store.close()
    }
})
