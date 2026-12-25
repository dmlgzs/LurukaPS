import assert from 'node:assert/strict'
import test from 'node:test'
import { achievementCatalogue } from '../src/achievements.js'
import { CombatLayout } from '../src/combat-layout.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { heroGiftRecipient } from '../src/hero-favor-ownership.js'
import { ownedDormHero } from '../src/home-dorm.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { queryDraft } from '../src/query-draft.js'
import { Store } from '../src/store.js'
import { wholeRequests } from '../src/whole-requests.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables),
    now = 1797359061
async function play(t, whole) {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, {
            rng: (min, max) => (max === undefined ? 0 : min),
            clock: () => now,
            arenaClockMs: () => now * 1000,
        }),
        session = { token: '0'.repeat(48) },
        log = []
    let seq = 1
    const send = async (name, value = {}) => {
        const entry = protocol.byName.get('CSProto' + name),
            payload = entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0)
        try {
            const packets = await game.dispatch(session, { id: entry.id, seq: seq++, payload })
            log.push([name, ...packets.map((packet) => [packet.id, Buffer.from(packet.payload).toString('hex')])])
        } catch (error) {
            log.push([name, String(error.message)])
        }
        return typeof log.at(-1)[1] !== 'string'
    }
    const names = whole ? [...game.handlers.keys()].map((id) => protocol.byId.get(id).name) : []
    names.forEach((name) => wholeRequests.add(name))
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    try {
        await send('Login', { open_id: 'copies' })
        store.setOnline(session.id, true, session.token)
        await send('EnterGame', { open_id: 'copies' })
        await send('MapLoadFinish')
        const model = achievementCatalogue(tables),
            [first, second] = model.rows.filter((row) => model.rules.get(row.id).supported)
        store.transact(session.id, 0, (state) => {
            for (const { id, param } of [first, second])
                state.achievements.entries[id] = { value: param, finishTime: now, claimed: false }
            Object.assign(state.dailyActive.day.counts, { 11006: 900, 12001: 1 })
        })
        await send('GamePause', { operate: true, game_time: '1' })
        const hero = store.load(session.id).state.player.heros_info.heros[0].guid
        restore.mock.resetCalls()
        const accepted = []
        for (const [name, value] of [
            ['AchievementReward', { u32: first.id }],
            ['AchievementReward', { u32: first.id }],
            ['GetActiveReward', { u32s: [1, 2] }],
            ['GetActiveReward', { u32s: [3] }],
            ['ChangeSign', { sign: Buffer.from('hello') }],
            ['ChangeBirthday', { month: 3, day: 4 }],
            ['RedPointSet', { id: 5, sub_id: 1, flag: true }],
            ['GradeUpHero', { u64: hero }],
            ['WorldMapMarkAdd', { mark_id: 1, map_id: 100, pos_x: 1, pos_y: 2, pos_z: 3, notes: 'here' }],
            ['ShopBuyItems', { shop_id: 1, items: [{ slot_id: 1, goods_id: 1, times: 1 }] }],
            ['SetPetBoxInfo', {}],
            ['GamePause', { operate: false, game_time: '2' }],
        ])
            if (await send(name, value)) accepted.push(name)
        return { log: log.slice(1), accepted, decoded: restore.mock.callCount(), state: store.load(session.id).state }
    } finally {
        names.forEach((name) => wholeRequests.delete(name))
        restore.mock.restore()
        store.close()
    }
}

test('requests on a private copy answer and store what they did on a decoded save', async (t) => {
    const clock = Date.now
    Date.now = () => now * 1000
    try {
        const listed = wholeRequests.size,
            whole = await play(t, true),
            copied = await play(t, false)
        assert.equal(wholeRequests.size, listed)
        assert.deepEqual(copied.log.slice(2), whole.log.slice(2))
        assert.deepEqual(copied.state, whole.state)
        assert.ok(whole.decoded > 10)
        assert.equal(copied.decoded, 0, 'the save is never decoded again')
        for (const name of ['AchievementReward', 'GetActiveReward', 'ChangeSign', 'GamePause'])
            assert.ok(copied.accepted.includes(name), `${name} was accepted`)
    } finally {
        Date.now = clock
    }
})

test('every exception names a request that has a handler', () => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables)
    for (const name of wholeRequests) assert.ok(game.handlers.has(protocol.byName.get(name)?.id), name)
    store.close()
})

test('gifts and dorm visits change the request copy of a hero, not the shared one', async (t) => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 }),
        session = { token: '0'.repeat(48) },
        login = protocol.byName.get('CSProtoLogin')
    t.after(() => store.close())
    await game.dispatch(session, { id: login.id, seq: 1, payload: protocol.encode(login.req, { open_id: 'gifts' }) })
    const base = store.load(session.id).state,
        heroes = structuredClone(base.player.heros_info.heros)
    Object.freeze(base.player.heros_info.heros.map(Object.freeze))
    let checked = 0
    for (const { conf_id, guid } of heroes)
        for (const find of [
            (state) => heroGiftRecipient(tables, state, conf_id),
            (state) => ownedDormHero(tables, state, guid),
        ]) {
            const { state } = queryDraft(base, true, true)
            let hero
            try {
                hero = find(state)
            } catch {
                continue
            }
            hero.favorability_exp = 77
            assert.equal(state.player.heros_info.heros.find((row) => row.guid === guid).favorability_exp, 77)
            checked++
        }
    assert.ok(checked > 0)
    assert.deepEqual(base.player.heros_info.heros, heroes)
})
