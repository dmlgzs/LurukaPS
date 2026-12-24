import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CombatLayout } from '../src/combat-layout.js'
import { ErrorCode } from '../src/error-codes.js'
import { Store } from '../src/store.js'

const seed = () => ({
    player: { basic_info: { id: 1 }, heros_info: { heros: [], battle_infos: [] } },
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {} },
})
const fork = (base) => ({ ...base, combat: { ...base.combat, entities: { ...base.combat.entities } } })
function open(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'battle-commit-')),
        store = new Store(path.join(dir, 'test.sqlite'), { layoutVersion: 5, flushIntervalMs: 60000 })
    t.after(async () => {
        await store.closeAsync()
        fs.rmSync(dir, { recursive: true, force: true })
    })
    store.login('battle', seed)
    store.setOnline(1, true, 'first')
    return store
}
const report = (store, hp, options = {}) =>
        store.transact(1, 10705, (s) => ((s.combat.entities[1] = { hp }), hp), {
            defer: true,
            logDeferred: true,
            fork,
            commitOwner: () => true,
            ...options,
        }),
    kill = (store, options) => report(store, 0, { persistWhen: () => true, ...options }),
    hp = (store) => store.read(1, (s) => s.combat.entities[1].hp, { cacheKey: {} }),
    logs = (store) => store.db.prepare('SELECT message_id FROM request_log ORDER BY rowid').pluck().all(),
    revision = (store) => store.db.prepare('SELECT revision FROM players WHERE account_id=1').pluck().get()

test('a kill is acknowledged only after the writer commits it with its pending prefix', async (t) => {
    const store = open(t),
        before = revision(store),
        logged = logs(store).length
    report(store, 5)
    const reply = kill(store)
    assert.equal(typeof reply.then, 'function')
    assert.equal(store.waitingForCommit(1), true)
    // The kill can still fail, so only the earlier report is published.
    assert.equal(store.pending.get(1).state.combat.entities[1].hp, 5)
    assert.equal(revision(store), before)
    assert.equal(await reply, 0)
    assert.equal(revision(store), before + 1)
    assert.equal(logs(store).length, logged + 2)
    assert.equal(store.pending.size, 0)
    assert.equal(store.load(1).state.combat.entities[1].hp, 0)
    const restore = t.mock.method(CombatLayout.prototype, 'restore')
    assert.equal(hp(store), 0)
    report(store, 0)
    assert.equal(restore.mock.callCount(), 0, 'the next report continues from the accepted state')
})

test('a failed commit rejects the reply and keeps the earlier accepted reports', async (t) => {
    const store = open(t),
        before = revision(store)
    report(store, 5)
    store.db.exec("CREATE TRIGGER stop_log BEFORE INSERT ON request_log BEGIN SELECT RAISE(ABORT,'disk failed'); END")
    await assert.rejects(Promise.resolve(kill(store)), /disk failed/)
    assert.equal(revision(store), before)
    assert.equal(hp(store), 5)
    store.db.exec('DROP TRIGGER stop_log')
    assert.equal(await kill(store), 0)
    assert.equal(revision(store), before + 1)
    assert.equal(hp(store), 0)
})

test('a replaced connection commits nothing', async (t) => {
    const store = open(t),
        before = revision(store)
    report(store, 5)
    assert.throws(() => kill(store, { commitOwner: () => false }), { code: ErrorCode.PlayerNotOnline })
    assert.equal(revision(store), before)
    assert.equal(hp(store), 5)
    assert.equal(store.activeFlush, undefined)
})

test('a kill during another write still waits for its own commit', async (t) => {
    const store = open(t)
    report(store, 5)
    const flush = store.flushDeferred(),
        reply = kill(store)
    await flush
    assert.equal(await reply, 0)
    assert.equal(store.load(1).state.combat.entities[1].hp, 0)
    assert.equal(store.pending.size, 0)
})
