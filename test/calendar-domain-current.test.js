import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'
import { putWorld, worldView } from '../src/world-object-draft.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const seed = () => ({
    player: { basic_info: { id: 1 }, heros_info: { heros: [], battle_infos: [] } },
    world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
    combat: { map_id: 100, runtimeEpoch: 4, entities: { 1: { hp: 7 } }, bullets: {} },
    worldObjectAoi: { version: 1, connection_hash: 'calendar', scene: { map_id: 100, runtime_epoch: 4 }, agents: {} },
    worldObjects: { '100:1': { obj_id: 1, complete: true, claims: { reward: true } } },
    battlePass: { activeKey: '1001:10', seasons: { '1001:10': { level: 1, observedSources: 'before' } } },
})
function change(s) {
    putWorld(s, '100:1', { ...worldView(s)['100:1'], complete: false, claims: {} })
    s.worldDailyCollectionClock = { version: 1, next_time: 1800000010 }
    s.battlePass.seasons['1001:10'].observedSources = 'after'
}
const options = () => ({
    local: true,
    managedRows: true,
    observation: { calendar: true, reuse: () => false, clean: () => false },
    achievementSources: true,
    commitOwner: () => true,
})

test('calendar domain composes exact full-save state and rolls back before publishing any resident view', async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-domain-')),
        file = path.join(directory, 'test.sqlite'),
        db = new Store(file, { layoutVersion: 5 }),
        oracle = new Store(':memory:', { layoutVersion: 5 }),
        key = {},
        narrow = t.mock.method(CombatLayout.prototype, 'packPresence')
    t.after(() => {
        const resolved = fs.realpathSync(directory)
        assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()))
        assert(path.basename(resolved).startsWith('calendar-domain-'))
        fs.rmSync(resolved, { recursive: true })
    })
    let expected
    try {
        for (const store of [db, oracle]) {
            store.login('calendar', seed)
            store.setOnline(1, true, 'calendar')
            store.transact(1, 0, (s) => {
                s.ready = true
            })
        }
        const before = db.load(1)
        const view = (s) => ({ objects: s.worldObjects, clock: s.worldDailyCollectionClock })
        const visibleBefore = structuredClone(db.read(1, view, { cacheKey: key }))
        db.db.exec(`CREATE TRIGGER calendar_failure BEFORE INSERT ON world_progress
            WHEN NEW.kind='worldDailyCollectionClock' BEGIN SELECT RAISE(ABORT,'calendar commit failure'); END`)
        await assert.rejects(async () => db.transact(1, 11237, change, options()), /calendar commit failure/)
        assert.deepEqual(db.read(1, view, { cacheKey: key }), visibleBefore)
        assert.deepEqual(db.load(1), before)
        db.db.exec('DROP TRIGGER calendar_failure')
        await db.transact(1, 11237, change, options())
        assert(narrow.mock.calls.at(-1)?.arguments[6] && narrow.mock.calls.at(-1)?.result)
        oracle.transact(1, 11237, change, { local: true, managedRows: true })
        assert.deepEqual(db.load(1), oracle.load(1))
        assert.deepEqual(
            db.read(1, (s) => s.worldObjects, { cacheKey: key }),
            oracle.load(1).state.worldObjects,
        )
        assert.deepEqual(
            db.read(1, (s) => s.worldDailyCollectionClock, { cacheKey: key }),
            { version: 1, next_time: 1800000010 },
        )
        assert.equal(
            db.read(1, (s) => s.battlePass.seasons['1001:10'].observedSources, { cacheKey: key }),
            'after',
        )
        narrow.mock.resetCalls()
        await db.transact(
            1,
            11237,
            (s) => {
                change(s)
                s.player.basic_info.lv = 2
            },
            options(),
        )
        assert(!narrow.mock.calls.some((call) => call.result), 'a mixed player edit uses the full transaction')
        assert.equal(db.load(1).state.player.basic_info.lv, 2)
        assert.equal(db.load(1).state.combat.entities['1'].hp, 7)
        expected = db.load(1)
    } finally {
        await db.closeAsync()
        oracle.close()
    }
    const reopened = new Store(file)
    try {
        assert.deepEqual(reopened.load(1), expected)
    } finally {
        reopened.close()
    }
})
