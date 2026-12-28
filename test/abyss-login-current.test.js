import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { configTime } from '../src/shops.js'

const config = configuration(),
    tables = new Tables(config.tables),
    season = tables.get('abbys_time')[0],
    now = configTime(season.startTime) + 60,
    fields = ['newer', 'persistent', 'rotation'],
    levelIds = (mode) =>
        String(mode === 3 ? season.level : tables.find('abbys_mode', mode).level)
            .split('|')
            .map(Number)

function fixture(openId) {
    const protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, tables, { clock: () => now })
    let sequence = 1
    const call = (session, name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: sequence++, payload: protocol.encode(entry.req, request) })
    }
    const enter = (name = 'EnterGame', request = {}) => {
        const session = {},
            packets = call(session, name, { open_id: openId, ...request })
        return { session, packets }
    }
    const initial = (packets, name) => {
        const entry = protocol.byName.get('SCProtoAbyssData'),
            pushes = packets.filter((packet) => packet.id === entry.id),
            loginIndex = packets.findIndex((packet) => packet.id === protocol.byName.get('CSProto' + name).id)
        assert.equal(pushes.length, 1, 'first UI read must have a complete cache without a prior11449/11454')
        assert.equal(pushes[0].seq ?? 0, 0, '11450 is an unsolicited push, not an invented request response')
        assert(loginIndex >= 0 && loginIndex < packets.indexOf(pushes[0]), 'player entry precedes the cached ledger')
        return protocol.decode(entry.rsp, pushes[0].payload)
    }
    return { protocol, store, game, call, enter, initial }
}

test('current first login primes all three abyss mode lists before the first page read and keeps11449 refresh read-only', () => {
    const f = fixture('abyss-first-page-current')
    try {
        const { session, packets } = f.enter(),
            initial = f.initial(packets, 'EnterGame'),
            before = f.store.load(session.id).state
        for (const [index, field] of fields.entries()) {
            const levels = initial[field + '_mode_info']
            assert.deepEqual(
                levels.map((level) => level.cur_level),
                levelIds(index + 1),
            )
            assert(levels.every((level) => !level.passed && level.star_num === 0 && !level.pass_level_reward_flag))
            assert.deepEqual(initial[field + '_star_reward_info'].reward_list, [])
        }
        for (const level of initial.rotation_mode_info) {
            const config = tables.find('abbys_level', level.cur_level)
            assert.equal(level.inherited, true)
            assert.deepEqual(
                level.challenge_list.map((room) => room.dungeon_id),
                config.dungeonId.split('|').map(Number),
            )
            assert(level.challenge_list.every((room) => !room.win && room.heros.length === 0 && !room.buff_id))
        }
        assert.equal(initial.rotation_id, season.id)
        assert.equal(initial.rotation_mode_end_time, configTime(season.endTime))
        assert.equal(before.abyss, undefined, 'publishing the cache must not create progress or reward receipts')
        assert.equal(before.abyssRun, undefined)
        assert.equal(
            f.store.db.prepare('SELECT count(*) AS n FROM request_log WHERE message_id IN (11449,11454)').get().n,
            0,
        )
        const response = f.call(session, 'AbyssData'),
            entry = f.protocol.byName.get('CSProtoAbyssData'),
            packet = response.find((value) => value.id === entry.id)
        assert(packet.seq > 0)
        assert.deepEqual(f.protocol.decode(entry.rsp, packet.payload), initial)
        const after = f.store.load(session.id).state
        assert.deepEqual(after.abyss, before.abyss)
        assert.deepEqual(after.player, before.player)
        assert.deepEqual(after.world, before.world)
    } finally {
        f.store.close()
    }
})

test('current reconnect primes saved abyss progress and paid flags atomically when11450 encoding fails then succeeds', () => {
    const f = fixture('abyss-reconnect-page-current')
    try {
        const { session } = f.enter()
        f.store.transact(session.id, 0, (state) => {
            // Controlled saved records isolate cache synchronization, not earned
            // gameplay. No battle, qualification replay or reward grant runs.
            state.abyss = {
                modes: {
                    1: { levels: { [levelIds(1)[0]]: { passed: true, star_num: 2, pass_level_reward_flag: true } } },
                },
                rotation: { id: season.id, levels: { [levelIds(3)[0]]: { passed: false, star_num: 1 } } },
            }
        })
        const before = f.store.load(session.id),
            encode = f.protocol.encode.bind(f.protocol),
            schema = f.protocol.byName.get('SCProtoAbyssData').rsp,
            failedSession = {}
        try {
            f.protocol.encode = (type, data) => {
                if (type === schema) throw Error('abyss initial cache codec failure')
                return encode(type, data)
            }
            assert.throws(
                () => f.call(failedSession, 'EnterGame', { open_id: 'abyss-reconnect-page-current', reconnect: true }),
                /abyss initial cache codec failure/,
            )
            assert.deepEqual(
                f.store.load(session.id),
                before,
                'failed cache encoding cannot commit partial entry state',
            )
            assert(!failedSession.entered)
        } finally {
            f.protocol.encode = encode
        }
        const reconnect = f.enter('EnterGame', { reconnect: true }),
            initial = f.initial(reconnect.packets, 'EnterGame'),
            saved = initial.newer_mode_info[0],
            after = f.store.load(session.id).state
        assert.equal(saved.cur_level, levelIds(1)[0])
        assert.equal(saved.passed, true)
        assert.equal(saved.star_num, 2)
        assert.equal(saved.pass_level_reward_flag, true)
        assert.equal(initial.rotation_mode_info[0].star_num, 1)
        assert.equal(initial.rotation_mode_info[0].passed, false)
        assert.deepEqual(after.abyss, before.state.abyss)
        assert.deepEqual(after.player.sbag_infos, before.state.player.sbag_infos)
        assert.equal(after.player.basic_info.gold, before.state.player.basic_info.gold)
        assert.equal(after.player.basic_info.diamond, before.state.player.basic_info.diamond)
        assert.equal(after.abyssRun, undefined)
    } finally {
        f.store.close()
    }
})
