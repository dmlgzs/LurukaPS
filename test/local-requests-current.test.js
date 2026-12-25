import assert from 'node:assert/strict'
import test from 'node:test'
import { achievementCatalogue } from '../src/achievements.js'
import { CombatLayout } from '../src/combat-layout.js'
import { configuration } from '../src/config.js'
import { Game } from '../src/game.js'
import { localRequests } from '../src/local-requests.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'

const config = configuration(),
    protocol = new Protocol(config.base),
    tables = new Tables(config.tables)

test('claims and purchases work on a private copy instead of a decoded save', async (t) => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        now = 1797359061,
        game = new Game(protocol, store, tables, { clock: () => now, arenaClockMs: () => now * 1000 }),
        session = { token: '0'.repeat(48) }
    t.after(() => {
        CombatLayout.verifyCarried = Store.verifyAccepted = false
        store.close()
    })
    for (const name of localRequests) {
        const entry = protocol.byName.get(name)
        assert.ok(entry && game.handlers.has(entry.id), `${name} has a handler`)
    }
    let seq = 1
    const send = async (name, value = {}) => {
        const entry = protocol.byName.get('CSProto' + name),
            payload = entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0)
        const packets = await game.dispatch(session, { id: entry.id, seq: seq++, payload })
        return packets.map((packet) => protocol.byId.get(packet.id).name)
    }
    await send('Login', { open_id: 'claims' })
    store.setOnline(session.id, true, session.token)
    await send('EnterGame', { open_id: 'claims' })
    await send('MapLoadFinish')
    const model = achievementCatalogue(tables),
        [row, other] = model.rows.filter((row) => model.rules.get(row.id).supported)
    store.transact(session.id, 0, (state) => {
        for (const { id, param } of [row, other])
            state.achievements.entries[id] = { value: param, finishTime: now, claimed: false }
        Object.assign(state.dailyActive.day.counts, { 11006: 900, 12001: 1 })
    })
    await send('GamePause', { operate: true, game_time: '1' })
    CombatLayout.verifyCarried = true
    const restore = t.mock.method(CombatLayout.prototype, 'restore'),
        entries = () => store.load(session.id).state.achievements.entries
    assert.ok((await send('AchievementReward', { u32: row.id })).includes('CSProtoAchievementReward'))
    await send('AchievementReward', { u32: row.id })
    await send('GetActiveReward', { u32s: [1, 2] })
    assert.equal(restore.mock.callCount(), 0)
    assert.deepEqual([entries()[row.id].claimed, entries()[other.id].claimed], [true, false])
    assert.deepEqual(store.load(session.id).state.dailyActive.day.claimed, [1, 2])
    // A refused claim leaves nothing behind.
    const before = store.load(session.id).state
    await assert.rejects(async () => send('GetActiveReward', { u32s: [3] }))
    assert.deepEqual(store.load(session.id).state, before)
})
