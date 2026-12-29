import { achievementFixture } from './achievement-fixture.js'
import { notifyAchievements, achievementCatalogue } from '../src/achievements.js'
import { recordPlayerDamageReport } from '../src/player-damage-progress.js'
import { shopClearAlternativeValue } from '../src/shop-clear-progress.js'
import { refreshWindow } from '../src/shops.js'
import {
    publishRows,
    readBag,
    forkAchievementSources,
    markAchievementSource,
    pendingAchievementSources,
    acceptAchievementSources,
} from '../src/dirty-rows.js'
import { initialPetComprehension } from '../src/pet-comprehension.js'
import { createPets } from '../src/pets.js'
import { petGeneProjection } from '../src/pet-gene-projection.js'
import { deltaPage } from '../src/mail-history.js'
import { rememberCombatEnemyPresentation } from '../src/combat-enemy-lifecycle.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { advanceCombatEnergy, resetCombatEnergyClock, nextCombatEnergyAt } from '../src/combat-energy.js'
import {
    qualifyCurrentCombatWorld,
    currentFixedGroup,
    fundCurrentCombatActors,
} from './combat-normal-current-fixture.js'
import { refreshTaskProgress } from '../src/tasks.js'
import { applyRepairVisuals } from '../src/world-repairs.js'
import { addItems, spend, upgradeInventory, inventoryBefore, inventoryChanged } from '../src/inventory.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { base } from '../src/config.js'
import { Store } from '../src/store.js'
import { recordEntryWork, sceneObservation } from '../src/scene-observation.js'
import { prepareStamina } from '../src/stamina.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { CombatLayout } from '../src/combat-layout.js'
import { ErrorCode } from '../src/error-codes.js'
import { worldView, editWorld, putWorld, removeWorld, worldDelta, hasWorldDraft } from '../src/world-object-draft.js'
import { combatHurtIsDuplicate, combatSessionScope } from '../src/combat-hurt-receipts.js'
import { batchCommitted } from '../src/player-writer.js'
import { Worker } from 'node:worker_threads'
import { serialize } from 'node:v8'
import { findActor, linkedPets } from '../src/roster-index.js'
import { editPet, petView, petDelta } from '../src/roster-draft.js'
import {
    forkCombatJournal,
    effectRecord,
    writeEffect,
    recordBreakReceipt,
    writeDamageRecord,
    damageRecord,
    ownDamageRecord,
    sharesDamageJournal,
} from '../src/damage-journal.js'
import {
    observeRows,
    changedRows,
    writableRows,
    replaceCooldown,
    stackMaximum,
    readDraftField,
} from '../src/dirty-rows.js'
import { migrateStorage } from '../scripts/migrate-storage.mjs'
import { preflight, hash, orderHash, checkMigrationManifest } from '../scripts/storage-preflight.mjs'
import { setCurrency } from './helpers/valid-player-data.js'

function fixture(t) {
    fs.mkdirSync(path.join(base, 'data'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(base, 'data/v5-'))
    t.after(() => {
        for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f))
        fs.rmdirSync(dir)
    })
    return path.join(dir, 'fixture.sqlite')
}
const guid = '18446744073709551615'
const seed = () => ({
    player: {
        basic_info: { id: 1 },
        heros_info: { heros: [], battle_infos: [{ hero_id: guid, hp: 120, sp: 5, alive_state: 0 }] },
    },
    world: { map_id: 100, pos: { x: 4, y: 5, z: 6 }, points: [5, 3], mount: '0' },
    combat: {
        runtimeEpoch: 4,
        map_id: 100,
        entities: { [guid]: { hp: 100 } },
        petSp: { 33: 0 },
        energyNaturalRemainders: { 33: 2.35 },
        bullets: {},
        hurt_receipts: { scope: 'test', receipt: { order: [1], ranges: [[1, 1]], recent: { 1: 'one' } } },
    },
    pets: [{ guid: '9007199254740997', name: 'test', data: 'a'.repeat(70000) }],
    playerDamageProgress: { total: guid },
    tasks: [],
    unknown: { feature: [null, false, 0] },
})
test('v5 scene reset commits before publishing a reusable observation and never consumes a failed deadline', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    const session = { entered: true, id: 1, token: 'reset' },
        now = 1800000000
    const game = {
        tables: new Tables(configuration().tables),
        store: db,
        teamV2: { runs: { routingVersion: new Map() } },
        activities: { day: () => 1 },
        maintenancePlan: () => ({ worldCollectionReady: true, durable: true }),
    }
    const checks = []
    const run = () => {
        const observation = sceneObservation(game, session, now, now * 1000)
        return db.transact(
            1,
            11237,
            (s, tx) => {
                checks.push([tx.observed, !!observation.householdReady])
                if (!tx.observed) {
                    s.worldDailyCollectionClock.next_time = 0
                    observation.finish(s, 0, [], true)
                }
            },
            { observation, local: true, managedRows: true, commitOwner: () => true, achievementSources: true },
        )
    }
    try {
        db.login('reset', seed)
        db.setOnline(1, true, session.token)
        db.transact(1, 0, (s) => {
            s.worldDailyCollectionClock = { version: 1, next_time: now }
            s.player.basic_info.lv = 1
            s.player.attr_infos = { attrs: [{ attr_id: 3, attr_val: '500' }] }
            prepareStamina(game.tables, s, now)
        })
        recordEntryWork(game, session, now)
        db.db.exec("CREATE TRIGGER deny_reset BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'deny reset');END")
        await assert.rejects(run(), /deny reset/)
        assert.equal(db.load(1).state.worldDailyCollectionClock.next_time, now)
        db.db.exec('DROP TRIGGER deny_reset')
        await run()
        assert(!db.pending.has(1))
        assert.equal(db.load(1).state.worldDailyCollectionClock.next_time, 0)
        await run()
        assert.deepEqual(checks, [
            [false, true],
            [false, true],
            [true, false],
        ])
    } finally {
        await db.closeAsync()
    }
})
test('v5 scene observation crosses idle seconds but expires on due work and rollback never advances its clock', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    const start = 1800000000,
        session = { id: 1, token: 'scene', entered: true },
        tables = new Tables(configuration().tables)
    const game = {
        tables,
        store: db,
        teamV2: { runs: { routingVersion: new Map() } },
        productionWorkPolicy: { policyId: 'idle' },
        activities: { day: () => 1, rows: [] },
        maintenancePlan: (_s, _c, _id, now) => (now >= start + 6 ? { homeDue: true } : undefined),
    }
    const run = (dt, fail = false) =>
        db.transact(
            1,
            11237,
            (s, tx) => {
                if (fail) throw Error('codec')
                return tx.observed
            },
            {
                observation: sceneObservation(game, session, start + dt, (start + dt) * 1000),
                local: true,
                managedRows: true,
                commitOwner: () => true,
                achievementSources: true,
            },
        )
    try {
        db.login('scene-clock', () => {
            const s = seed()
            s.player.basic_info.lv = 1
            s.player.attr_infos = { attrs: [{ attr_id: 3, attr_val: '500' }] }
            prepareStamina(tables, s, start)
            s.worldObjectAoi = {
                agents: {},
                version: 1,
                connection_hash: 'x',
                scene: { map_id: 100, runtime_epoch: 4 },
            }
            s.home = {
                productionWork: {
                    policyVersion: 'idle',
                    jobs: {},
                    nextAt: null,
                    settledAt: { n: String(start), d: '1' },
                },
            }
            return s
        })
        db.setOnline(1, true, session.token)
        db.transact(1, 1, (s) => {
            s.initial = true
        })
        const move = (x) =>
            db.transact(
                1,
                11073,
                (s) => {
                    s.world.pos.x = x
                    s.world.fall_recovery = { x }
                },
                {
                    defer: true,
                    movementOnly: () => true,
                    fork: (base) => ({ ...base, world: structuredClone(base.world) }),
                },
            )
        assert.equal(await run(0), false)
        move(10)
        move(11)
        const narrow = t.mock.method(CombatLayout.prototype, 'packPresence')
        assert.equal(await run(2), true)
        assert(narrow.mock.calls.at(-1)?.result)
        assert.equal(db.pending.get(1).scene.index.session.resident.state.world.pos.x, 11)
        assert.throws(() => run(4, true), /codec/)
        assert.equal(db.load(1).state.home.productionWork.settledAt.n, String(start + 2))
        assert.equal(await run(3), true)
        await db.flushDeferred()
        assert.equal(db.load(1).state.world.pos.x, 11)
        const restore = t.mock.method(CombatLayout.prototype, 'restore')
        const readX = () => db.read(1, (s) => s.world.pos.x, { cacheKey: session })
        assert.equal(readX(), 11)
        move(12)
        await db.flushDeferred()
        assert.equal(readX(), 12)
        assert.equal(await run(5), true)
        move(13)
        assert.equal(await run(5), true)
        assert(db.pending.get(1).scene.changes.position.length)
        move(14)
        await db.flushDeferred()
        assert.equal(readX(), 14)
        assert.equal(restore.mock.callCount(), 0)
        assert.equal(await run(6), false)
        assert.equal(await run(2), false)
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        assert.equal(reopened.load(1).state.home.productionWork.settledAt.n, String(start + 5))
        assert.equal(reopened.load(1).state.world.pos.x, 14)
        assert.deepEqual(reopened.load(1).state.world.fall_recovery, { x: 14 })
    } finally {
        reopened.close()
    }
})
test('v5 scene flush recognizes only pure movement following its exact acknowledged prefix', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    const game = { store: db, tables: {}, teamV2: { runs: { routingVersion: new Map() } } }
    const session = { entered: true, id: 1, token: 'motion' }
    const scene = () =>
        db.transact(1, 11237, (_, tx) => tx.observed, {
            managedRows: true,
            local: true,
            commitOwner: () => true,
            observation: sceneObservation(game, session, 200),
        })
    const move = (x) =>
        db.transact(
            1,
            11073,
            (s) => {
                s.world.pos.x = x
            },
            {
                defer: true,
                movementOnly: () => true,
                fork: (base) => ({ ...base, world: structuredClone(base.world) }),
            },
        )
    try {
        db.login('overlap', () => ({ ...seed(), worldObjectAoi: { version: 1, agents: {} } }))
        db.setOnline(1, true, session.token)
        db.transact(1, 1, (s) => {
            s.initial = true
        })
        assert.equal(await scene(), false)
        assert(db.pending.get(1).scene)
        // Issue both moves before the writer callback can run.
        const prefix = db.flushDeferred()
        move(10)
        move(11)
        assert(!db.pending.get(1).movementOnly)
        await prefix
        assert.equal(db.pending.get(1).movementOnly, true)
        assert.equal(await scene(), true)
        assert.equal(db.load(1).state.world.pos.x, 11)
        const mixed = db.flushDeferred()
        move(12)
        db.transact(
            1,
            10705,
            (s) => {
                s.extra = 1
            },
            { defer: true },
        )
        await mixed
        assert(!db.pending.get(1).movementOnly)
        await db.flushDeferred()
        db.transact(1, 1, (s) => {
            s.initial = false
        })
        await scene()
        db.db.exec("CREATE TRIGGER fail_prefix BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'prefix failed');END")
        const failed = db.flushDeferred()
        move(13)
        await assert.rejects(failed, /prefix failed/)
        assert(!db.pending.get(1).movementOnly)
        db.db.exec('DROP TRIGGER fail_prefix')
        await db.flushDeferred()
        await scene()
        const old = db.flushDeferred()
        move(14)
        db.setOnline(1, true, 'replacement')
        await old
        assert(!db.pending.get(1).movementOnly)
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        const s = reopened.load(1).state
        assert.equal(s.world.pos.x, 14)
        assert.equal(s.extra, 1)
        assert.equal(reopened.db.prepare('SELECT count(*) n FROM request_log WHERE message_id=11237').get().n, 4)
    } finally {
        reopened.close()
    }
})
test('v5 scene batches keep acknowledged rows across rejected writes and drain on durable edges and close', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    const actor = '216172782119884135'
    const game = { store: db, tables: {}, teamV2: { runs: { routingVersion: new Map() } } }
    const session = { entered: true, id: 1, token: 'actor' }
    const run = (fn, msg = 11234) =>
        db.transact(1, msg, fn, {
            managedRows: true,
            local: true,
            commitOwner: () => true,
            achievementSources: true,
            observation: sceneObservation(game, session, 200),
        })
    const log = () => db.db.prepare('SELECT message_id FROM request_log WHERE account_id=1 ORDER BY id').pluck().all()
    const revision = () => db.playerById.get(1).revision
    const lease = (s) => s.worldObjectAoi.agents[actor]
    try {
        db.login('scene', () => ({
            ...seed(),
            worldObjectAoi: { version: 1, connection_hash: 'x', scene: { map_id: 100, runtime_epoch: 4 }, agents: {} },
            combatEnemyPresentations: { 100: {} },
            home: { productionWork: { jobs: {}, nextAt: null, settledAt: { n: '1', d: '1' } } },
        }))
        db.setOnline(1, true, session.token)
        db.transact(1, 10, (s) => {
            s.initial = true
            s.combat.enemyActivations = {}
        })
        const rev = revision()
        let held
        assert.equal(
            run((s) => {
                s.worldObjectAoi.agents[actor] = held = { active: true, source_key: 'enemy:1:5' }
                s.home.productionWork.settledAt.n = '200'
                return 'issued'
            }),
            'issued',
        )
        held.active = false
        assert(db.pending.get(1)?.scene)
        assert.equal(lease(db.load(1).state).active, true)
        run((s) => {
            lease(s).active = false
        }, 11237)
        assert.equal(revision(), rev)
        assert.deepEqual(log(), [10])
        assert.equal(lease(db.load(1).state).active, false)
        assert.equal(db.load(1).state.home.productionWork.settledAt.n, '200')
        db.db.exec(
            "CREATE TRIGGER reject_scene BEFORE INSERT ON request_log WHEN NEW.message_id=11237 BEGIN SELECT RAISE(ABORT,'no scene');END",
        )
        await assert.rejects(db.flushDeferred(), /no scene/)
        assert.equal(revision(), rev)
        assert.deepEqual(log(), [10])
        assert(db.requiresDrain(1))
        assert.equal(lease(db.load(1).state).active, false)
        db.db.exec('DROP TRIGGER reject_scene')
        await db.flushDeferred()
        assert.equal(revision(), rev + 1)
        assert.deepEqual(log(), [10, 11234, 11237])
        run((s) => {
            lease(s).active = true
            s.combat.enemyActivations = {
                [actor]: {
                    active: true,
                    generation: 1,
                    scopeKey: 'runtime:4:world:100:' + actor,
                    sourceKind: 'runtime',
                    packIds: [5],
                    activatedAtMs: '0',
                },
            }
            s.combat.nextEnemyGeneration = 2
            rememberCombatEnemyPresentation(s, actor, 5)
        })
        assert(db.pending.get(1)?.scene)
        assert.equal(db.load(1).state.combat.enemyActivations[actor].generation, 1)
        const narrow = t.mock.method(CombatLayout.prototype, 'packPresence')
        run((s) => {
            rememberCombatEnemyPresentation(s, '216172782119884136', 6)
        })
        assert(narrow.mock.calls.at(-1)?.result)
        assert.equal(
            db.pending.get(1).scene.changes.rows.filter(([kind]) => kind.startsWith('enemyPresentation:')).length,
            2,
        )
        assert.equal(db.pending.get(1).scene.changes.rows.filter(([kind]) => kind === 'enemyActivations').length, 1)
        db.db.exec("CREATE TRIGGER reject_mixed BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'no mixed');END")
        const mixed = () =>
            run((s) => {
                s.player.basic_info.lv = 9
            })
        await assert.rejects(mixed(), /no mixed/)
        assert.equal(db.load(1).state.player.basic_info.lv, undefined)
        assert.equal(lease(db.load(1).state).active, true)
        db.db.exec('DROP TRIGGER reject_mixed')
        await mixed()
        assert.equal(revision(), rev + 2)
        assert(!db.pending.has(1))
        assert.deepEqual(log(), [10, 11234, 11237, 11234, 11234, 11234])
        run((s) => {
            lease(s).active = false
        }, 11237)
        assert(db.pending.has(1))
        db.setOnline(1, false)
        db.setOnline(1, true, 'replacement')
        assert.equal(lease(db.load(1).state).active, false)
        assert(!db.pending.get(1).scene)
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        const s = reopened.load(1).state
        assert.equal(lease(s).active, false)
        assert.equal(s.player.basic_info.lv, 9)
        assert.equal(s.combat.enemyActivations[actor].generation, 1)
        assert.equal(s.combatEnemyPresentations[100][actor].pack_id, 5)
        assert.equal(s.combatEnemyPresentations[100]['216172782119884136'].pack_id, 6)
        assert.equal(s.home.productionWork.settledAt.n, '200')
    } finally {
        reopened.close()
    }
})
test('v5 local worker publishes once after commit, preserving the pending prefix on SQL failure', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    const run = (fn, owner = true) =>
        db.transact(1, 11237, fn, { managedRows: true, local: true, commitOwner: () => owner })
    const audit = () =>
        db.db
            .prepare(
                'SELECT message_id FROM request_log WHERE account_id=1 AND message_id IN (11073,11237) ORDER BY id',
            )
            .pluck()
            .all()
    try {
        db.login('scene-owner', seed)
        db.setOnline(1, true, 'owner')
        db.transact(
            1,
            11073,
            (s) => {
                s.world.area_id = 7
            },
            { defer: true, logDeferred: true },
        )
        const prefix = db.pending.get(1),
            token = db.readCacheToken(1)
        const change = (s) => {
            s.unknown.feature.push(8)
            return 'ok'
        }
        assert.throws(() => run(change, false), { code: ErrorCode.PlayerNotOnline })
        db.db.exec(
            "CREATE TRIGGER deny_scene BEFORE INSERT ON request_log WHEN NEW.message_id=11237 BEGIN SELECT RAISE(ABORT,'deny scene'); END",
        )
        const rejected = run(change)
        assert(db.waitingForCommit(1))
        assert.equal(db.pending.get(1), prefix)
        await assert.rejects(rejected, /deny scene/)
        const marker = () =>
            db.db
                .prepare(
                    'SELECT scene_commit FROM request_log WHERE account_id=1 AND message_id=11237 ORDER BY id DESC LIMIT 1',
                )
                .pluck()
                .get()
        assert.equal(marker(), undefined)
        assert.equal(db.pending.get(1), prefix)
        assert.equal(db.readCacheToken(1), token)
        assert.equal(db.requiresDrain(1), false)
        assert.deepEqual(audit(), [])
        assert.deepEqual(db.load(1).state.unknown, seed().unknown)
        db.db.exec('DROP TRIGGER deny_scene')
        const success = run(change)
        assert(db.activeFlush)
        assert.equal(await success, 'ok')
        assert(!db.waitingForCommit(1))
        assert(!db.pending.has(1))
        assert.notEqual(db.readCacheToken(1), token)
        assert.deepEqual(audit(), [11073, 11237])
        const [rev, batch] = marker().split(':')
        assert.equal(db.db.prepare('SELECT scene_commit FROM request_log WHERE message_id=11073').pluck().get(), null)
        const receipt = [{ id: 1, revision: Number(rev) }]
        assert(batchCommitted(db.db, receipt, batch, true, 1))
        assert(!batchCommitted(db.db, receipt, 'another', true, 1))
        assert(!batchCommitted(db.db, receipt, batch, true, 2))
        assert.equal(db.db.prepare("SELECT count(*) FROM receipts WHERE domain='@commit'").pluck().get(), 0)
        const inline = run((s) => {
            s.serial = db.nextSequence('scene-seq')
            return s.serial
        })
        assert.equal(inline, 1)
        assert(!batchCommitted(db.db, receipt, batch, true, 1))
        assert(!batchCommitted(db.db, [{ id: 1, revision: Number(rev) + 1 }], batch, true, 1))
        assert.throws(
            () =>
                run(() => {
                    db.nextSequence('scene-seq')
                    throw Error('rollback sequence')
                }),
            /rollback sequence/,
        )
        assert.equal(
            run(() => db.nextSequence('scene-seq')),
            2,
        )
        const last = run((s) => {
            s.done = true
        })
        db.flushPending()
        await last
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        const { state } = reopened.load(1)
        assert.deepEqual(state.unknown.feature, [null, false, 0, 8])
        assert.equal(state.world.area_id, 7)
        assert.equal(state.done, true)
        assert.equal(state.serial, 1)
    } finally {
        reopened.close()
    }
})
test('v5 full high-index session receipts detach both ways and retain legacy payloads', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    try {
        db.login('high-ring', seed)
        db.setOnline(1, true, 'high-session')
        let retained
        const max = 2147483647
        db.transact(
            1,
            10705,
            (s) => {
                const c = { state: s, combatSessionId: 'high-session' }
                for (let i = max; i >= max - 512; i--)
                    assert.equal(combatHurtIsDuplicate(c, { dmg_inc_id: i, hp_change: -1 }), false)
                retained = s.combat.hurt_receipts.receipt
            },
            { defer: true },
        )
        const before = structuredClone(retained)
        assert.equal(before.order.length, 512)
        assert.equal(before.recent[max], undefined)
        const flushing = db.flushDeferred()
        retained.order.length = 0
        retained.recent[max - 1] = 'changed'
        retained.ranges[0][0] = 1
        await flushing
        const read = () => db.load(1).state.combat.hurt_receipts.receipt
        assert.deepEqual(read(), before)
        const result = read()
        result.recent[max - 2] = 'mutated'
        result.order.shift()
        result.ranges[0][1] = 1
        assert.deepEqual(read(), before)
        db.transact(1, 10705, (s) => {
            const c = { state: s, combatSessionId: 'high-session' }
            assert(combatHurtIsDuplicate(c, { dmg_inc_id: max, hp_change: -1 }))
            assert.throws(() => combatHurtIsDuplicate(c, { dmg_inc_id: max - 2, hp_change: -2 }), /Conflicting/)
            s.combat.hurt_receipts.receipt.recent[max - 1] = { legacy: [1] }
        })
        read().recent[max - 1].legacy.push(2)
        assert.deepEqual(read().recent[max - 1], { legacy: [1] })
        const view = new Uint8Array([8, 9, 10])
        db.transact(1, 10705, (s) => {
            s.combat.energyTrace = [{ wire: view, other: view.subarray(1), n: 9007199254740993n }]
        })
        view[0] = 99
        const trace = () => db.load(1).state.combat.energyTrace[0]
        const first = trace()
        assert.deepEqual([...first.wire], [8, 9, 10])
        first.other[0] = 7
        assert.equal(first.wire[1], 7)
        assert.deepEqual([...trace().wire], [8, 9, 10])
        assert.equal(trace().n, 9007199254740993n)
        db.setOnline(1, true, 'another-session')
        assert.equal(db.load(1).state.combat.energyTrace, undefined)
    } finally {
        await db.closeAsync()
    }
})
test('v5 connection receipts follow commit, rollback and owner changes without losing durable damage or Break', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const hit = (token, index, amount = 1) =>
        db.transact(
            1,
            10705,
            (state) => {
                const c = { state, combatSessionId: token }
                if (combatHurtIsDuplicate(c, { dmg_inc_id: index, from_id: '7', tar_id: guid, hp_change: -amount }))
                    return false
                state.combat.entities[guid].hp -= amount
                state.combat.hitSpRecovery = {
                    version: 1,
                    scope: combatSessionScope(c),
                    epoch: 4,
                    actors: { 7: { time: index } },
                    starts: {},
                }
                state.combat.serverBreakHurtReceipts = { ...state.combat.serverBreakHurtReceipts, [index]: true }
                return true
            },
            { defer: true },
        )
    try {
        db.login('session', seed)
        db.setOnline(1, true, 'a')
        assert(hit('a', 1))
        const saving = db.flushDeferred()
        assert(hit('a', 2))
        await saving
        db.db.exec("CREATE TRIGGER cancel BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'cancel commit'); END")
        await assert.rejects(db.flushDeferred(), /cancel commit/)
        assert.equal(db.load(1).state.combat.hitSpRecovery.actors[7].time, 2)
        db.db.exec('DROP TRIGGER cancel')
        await db.flushDeferred()
        assert.equal(hit('a', 1), false)
        assert.throws(() => hit('a', 2, 9), /Conflicting combat damage index/)
        db.flushPending()
        const live = db.load(1).state.combat
        live.hitSpRecovery.actors[7].time = 99
        assert.equal(db.load(1).state.combat.hitSpRecovery.actors[7].time, 2)
        assert.equal(
            db.db
                .prepare(
                    "SELECT count(*) FROM receipts WHERE domain IN ('hurt_receipts','recentBlock','hitSpRecovery')",
                )
                .pluck()
                .get(),
            0,
        )
        assert(hit('a', 3))
        db.setOnline(1, true, 'b')
        assert.equal(db.load(1).state.combat.hurt_receipts, undefined)
        assert(hit('b', 1))
        db.flushPending()
        assert.equal(hit('b', 1), false)
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        const b = reopened.load(1).state.combat
        assert.equal(b.entities[guid].hp, 96)
        assert.deepEqual(b.serverBreakHurtReceipts, { 1: true, 2: true, 3: true })
        assert.equal(b.hurt_receipts, undefined)
        assert.equal(b.hitSpRecovery, undefined)
    } finally {
        reopened.close()
    }
})
test('v5 combat telemetry stays private to its owner and never enters a durable worker batch', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const trace = (s) => {
        s.bossBattleTrace = [{ time: 1 }]
        s.combat.energyTrace = [{ time: 2 }]
        s.combat.nearDeathReports = [{ time: 3, shield_cur: [{ id: 4, val: 8 }] }]
        s.combat.kiboDuelTreeReport = { guids: [guid], received_at: 4 }
    }
    try {
        db.login('traces', seed)
        const post = Worker.prototype.postMessage
        let batches = 0
        t.mock.method(Worker.prototype, 'postMessage', function (message, ...args) {
            if (message.rows) {
                batches++
                assert.doesNotMatch(
                    JSON.stringify(message.rows),
                    /energyTrace|nearDeathReports|bossBattleTrace|kiboDuelTreeReport/,
                )
            }
            return post.call(this, message, ...args)
        })
        db.setOnline(1, true, 'owner')
        db.transact(1, 10705, trace, { defer: true })
        const old = db.pending.get(1).state
        const saving = db.flushDeferred()
        old.combat.nearDeathReports[0].shield_cur[0].val = 999
        await saving
        assert.equal(batches, 1)
        const state = db.load(1).state
        assert.equal(state.combat.nearDeathReports[0].shield_cur[0].val, 8)
        assert.equal(state.combat.energyTrace[0].time, 2)
        assert.equal(state.bossBattleTrace[0].time, 1)
        assert.equal(state.combat.kiboDuelTreeReport.received_at, 4)
        assert.equal(
            db.db
                .prepare(
                    "SELECT count(*) FROM combat_states WHERE entity_key IN ('nearDeathReports','energyTrace','kiboDuelTreeReport')",
                )
                .pluck()
                .get(),
            0,
        )
        assert.equal(
            db.db.prepare("SELECT count(*) FROM player_extensions WHERE source_key='bossBattleTrace'").pluck().get(),
            0,
        )
        db.transact(1, 10705, trace, { defer: true })
        db.setOnline(1, false)
        db.flushPending()
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, seed())
    } finally {
        again.close()
    }
})
test('v5 summon retries follow the actual connection while saved actors are available for retirement', async (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const f = achievementFixture('v5-summon-retry', file)
    const { store, session, tables, protocol, call } = f
    try {
        store.setOnline(session.id, true, session.token)
        store.transact(session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            fundCurrentCombatActors(tables, s, { heroes: [101014] })
        })
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const hero = f.state().player.heros_info.heros.find((h) => h.conf_id === 101014)
        const entry = protocol.byName.get('SCProtoCreateSummon')
        const spawn = () => {
            const packets = call('CreateSummon', {
                unit_id: hero.guid,
                summon_info: { summon_type: 2, config_id: 480141, skill_id: 10101412, lv: 1, unit_id: '0' },
                verify_info: { battle_index: '4294967297' },
            })
            return protocol.decode(entry.rsp, packets.find((p) => p.id === entry.id).payload).unit_id
        }
        const first = spawn()
        await store.flushDeferred()
        assert.notEqual(first, '0')
        assert.equal(spawn(), first)
        store.transact(
            session.id,
            10705,
            (s) => {
                s.combat.elements.bound = { tar_id: first, buff: { creator_id: hero.guid } }
                s.combat.elements.other = { tar_id: hero.guid, buff: { creator_id: hero.guid } }
            },
            { defer: true },
        )
        const effects = store.pending.get(session.id).state.combat.elements
        assert.equal(spawn(), first)
        assert.equal(store.pending.get(session.id).state.combat.elements, effects)
        store.flushPending()
        assert.equal(store.db.prepare("SELECT count(*) FROM receipts WHERE domain='summonRequests'").pluck().get(), 0)
        assert.equal(
            store.db.prepare("SELECT count(*) FROM combat_states WHERE entity_key='summonSession'").pluck().get(),
            0,
        )
        session.token = 'new-owner'
        store.setOnline(session.id, true, session.token)
        assert(f.state().combat.summons[first])
        store.transact(session.id, 10705, () => {}, { defer: true })
        const previous = store.pending.get(session.id)
        const encode = protocol.encode
        try {
            protocol.encode = function (type, ...args) {
                if (type === entry.rsp) throw Error('summon encoding failed')
                return encode.call(this, type, ...args)
            }
            assert.throws(spawn, /summon encoding failed/)
            assert.equal(store.pending.get(session.id), previous)
            assert.deepEqual(previous.state.combat.elements, effects)
        } finally {
            protocol.encode = encode
        }
        const second = spawn()
        assert.deepEqual(f.state().combat.elements, { other: effects.other })
        assert.equal(previous.state.combat.elements.bound.tar_id, first)
        assert.notEqual(first, second)
        assert.equal(f.state().combat.summons[first], undefined)
        call('RemoveSummon', { unit_id: second })
        await store.flushDeferred()
        assert.equal(spawn(), '0')
    } finally {
        await store.closeAsync()
    }
})
test('v5 inventory reports exact stack positions and preserves expiry, zero count and insertion order across rollback', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        initial = seed()
    setCurrency(initial, 'gold', 0)
    initial.player.sbag_infos = {
        items: [
            { guid: '1', itemid: 42, itemnum: 9, itemtype: 3, deadtime: 99 },
            { guid: '2', itemid: 42, itemnum: 2, itemtype: 3, deadtime: 101 },
            { guid: '3', itemid: 42, itemnum: 10, itemtype: 3 },
        ],
    }
    initial.inventoryVersion = 1
    initial.nextItemGuid = '9007199254740993'
    try {
        db.login('dirty-inventory', () => initial, { identityOnly: true })
        db.db.exec(
            "CREATE TRIGGER untouched_item BEFORE UPDATE ON items WHEN OLD.guid='1' BEGIN SELECT RAISE(ABORT,'changed expired stack');END",
        )
        const run = () =>
            db.transact(
                1,
                0,
                (s) => {
                    const base = s.player.sbag_infos.items
                    assert(Object.isFrozen(base))
                    upgradeInventory(s)
                    assert.equal(s.player.sbag_infos.items, base)
                    const delta = spend(s, new Map([[42, 3]]), 0, 100)
                    assert.deepEqual(
                        delta.map((r) => [r.guid, r.itemnum]),
                        [
                            ['2', 0],
                            ['3', 9],
                        ],
                    )
                    addItems(s, [
                        { itemid: 42, itemnum: 3 },
                        { itemid: 51, itemnum: 4 },
                    ])
                    addItems(s, [{ itemid: 52, itemnum: 5 }])
                    const items = s.player.sbag_infos.items
                    assert.equal(items[0], base[0])
                    assert.deepEqual([...changedRows(base, items)], ['1', '2', '3', '4'])
                    assert.deepEqual(base, initial.player.sbag_infos.items)
                },
                { managedRows: true },
            )
        db.db.exec(
            "CREATE TRIGGER failed_item BEFORE INSERT ON items WHEN NEW.item_id=52 BEGIN SELECT RAISE(ABORT,'failed append');END",
        )
        assert.throws(run, /failed append/)
        assert.deepEqual(db.load(1).state, initial)
        assert.equal(
            db.read(1, (s) => stackMaximum(s.player.sbag_infos.items)),
            3n,
        )
        db.db.exec('DROP TRIGGER failed_item')
        run()
        assert.equal(
            db.read(1, (s) => stackMaximum(s.player.sbag_infos.items)),
            9007199254740994n,
        )
    } finally {
        db.close()
    }
    const read = new Store(file)
    try {
        const after = read.load(1).state
        assert.deepEqual(
            after.player.sbag_infos.items.map((r) => [r.guid, r.itemnum]),
            [
                ['1', 9],
                ['2', 0],
                ['3', 12],
                ['9007199254740993', 4],
                ['9007199254740994', 5],
            ],
        )
        assert.equal(after.nextItemGuid, '9007199254740995')
        assert.equal(
            read.read(1, (s) => stackMaximum(s.player.sbag_infos.items)),
            9007199254740994n,
        )
    } finally {
        read.close()
    }
})
test('v5 inventory delta skips unchanged and net-zero edits but invalidates on allocator, row or shell replacement', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    const data = seed()
    setCurrency(data, 'gold', 0)
    data.player.sbag_infos = { items: [{ guid: '33', itemtype: 3, itemid: 42, itemnum: 5 }] }
    data.inventoryVersion = 1
    data.nextItemGuid = '34'
    try {
        db.login('bag-sync', () => data, { identityOnly: true })
        db.transact(
            1,
            0,
            (s) => {
                const bag = s.player.sbag_infos
                const before = inventoryBefore(bag)
                assert.equal(before, bag.items)
                upgradeInventory(s)
                s.nextItemGuid = '1'
                upgradeInventory(s)
                assert.equal(s.nextItemGuid, '34')
                assert(!inventoryChanged(before, bag))
                spend(s, new Map([[42, 2]]))
                assert(inventoryChanged(before, bag))
                addItems(s, [{ itemid: 42, itemnum: 2 }])
                assert(!inventoryChanged(before, bag))
                assert(inventoryChanged(before, { ...bag, extra: true }))
                bag.items = structuredClone(bag.items)
                assert(!inventoryChanged(before, bag))
                bag.items[0].itemnum++
                assert(inventoryChanged(before, bag))
            },
            { managedRows: true },
        )
        assert.equal(db.load(1).state.player.sbag_infos.items[0].itemnum, 6)
    } finally {
        db.close()
    }
})
test('v5 combat validates shared stack identities without opening the bag, detaching only for repair', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    const data = seed()
    data.player.sbag_infos = { items: [{ guid: '33', itemtype: 3, itemid: 42, itemnum: 5 }] }
    try {
        db.login('lazy-stack', () => data, { identityOnly: true })
        const check = (rows) => {
            let opens = 0,
                bag
            const s = {
                nextItemGuid: '1',
                inventoryVersion: 1,
                player: {
                    get sbag_infos() {
                        if (!bag) {
                            opens++
                            bag = { items: structuredClone(rows) }
                        }
                        return bag
                    },
                },
            }
            upgradeInventory(s, rows)
            assert.equal(s.nextItemGuid, '34')
            return { opens, bag }
        }
        const items = db.read(1, (s) => s.player.sbag_infos.items)
        assert.equal(stackMaximum(items), 33n)
        assert.equal(check(items).opens, 0)
        db.transact(1, 11073, (s) => s.world.pos.x++, { managedRows: true })
        assert.equal(
            db.read(1, (s) => s.player.sbag_infos.items),
            items,
        )
        assert.equal(check(items).opens, 0)
        db.transact(1, 0, (s) => {
            delete s.player.sbag_infos.items[0].itemtype
        })
        const legacy = db.read(1, (s) => s.player.sbag_infos.items)
        assert.equal(stackMaximum(legacy), undefined)
        const restored = check(legacy)
        assert.equal(restored.opens, 1)
        assert.equal(restored.bag.items[0].itemtype, 3)
        assert.equal(legacy[0].itemtype, undefined)
    } finally {
        db.close()
    }
})
test('v5 exchange escrow and snack returns update only the reserved stack and preserve its GUID', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, session, call, state, game } = achievementFixture('stack-refunds', file)
    try {
        store.transact(session.id, 0, (s) => {
            s.home.level = 6
            s.player.basic_info.lv = 36
            addItems(s, [
                { itemid: 400101, itemnum: 7 },
                { itemid: 9000101, itemnum: 10 },
                { itemid: 9000102, itemnum: 8 },
            ])
        })
        assert(game.tick(session.id, session).some((p) => p.id === 6219))
        const original = state().player.sbag_infos.items
        store.db.exec(
            "CREATE TRIGGER unrelated_stack BEFORE UPDATE ON items WHEN OLD.item_id=9000102 BEGIN SELECT RAISE(ABORT,'unrelated stack');END",
        )
        call('CSAddExchangeObj', { id: 10360011, num: 7, type: 3 })
        assert.equal(state().player.sbag_infos.items[0].itemnum, 0)
        call('CSCancelExangeObj', { id: 10360011 })
        assert.deepEqual(state().player.sbag_infos.items, original)
        const slot = { source_bag: 1, source_slot: 0 }
        call('OperateSnackBag', { ...slot, operate_type: 1, item_id: 9000101, item_num: 3 })
        assert.equal(state().player.sbag_infos.items[1].itemnum, 7)
        call('OperateSnackBag', { ...slot, operate_type: 0 })
        assert.deepEqual(state().player.sbag_infos.items, original)
    } finally {
        store.close()
    }
})
test('v5 world edit tracks nested edits, deletions and insertions, detaches retained drafts and supports legacy mutations', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    const row = (id) => ({ obj_id: id, active: true, state_data: { step: 0 }, claims: { stages: [1] } })
    initial.worldObjects = { '100:1': row(1), '100:2': row(2), '101:3': row(3) }
    let retained
    const run = (fn) => db.transact(1, 0, fn, { managedRows: true })
    try {
        db.login('world', () => initial, { identityOnly: true })
        const before = db.read(1, (s) => s.worldObjects)
        run((s) => {
            assert(hasWorldDraft(s))
            assert.equal(worldView(s), before)
        })
        assert.equal(
            db.read(1, (s) => s.worldObjects),
            before,
        )
        db.db.exec(
            "CREATE TRIGGER untouched BEFORE UPDATE ON world_objects WHEN OLD.source_key='101:3' BEGIN SELECT RAISE(ABORT,'updated sibling');END",
        )
        const edit = (s) => {
            const value = editWorld(s, '100:1')
            value.claims.stages.push(2)
            removeWorld(s, '100:2')
            putWorld(s, '100:4', row(4))
            assert.deepEqual([...worldDelta(before, worldView(s))], ['100:1', '100:2', '100:4'])
            retained = s
        }
        db.db.exec(
            "CREATE TRIGGER cancel BEFORE INSERT ON world_objects WHEN NEW.obj_id=4 BEGIN SELECT RAISE(ABORT,'cancel world');END",
        )
        assert.throws(() => run(edit), /cancel world/)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER cancel')
        run(edit)
        retained.worldObjects['100:1'].claims.stages.push(3)
        const current = db.read(1, (s) => s.worldObjects)
        assert.deepEqual(current['100:1'].claims.stages, [1, 2])
        assert.equal(current['101:3'], before['101:3'])
        assert.deepEqual(before, initial.worldObjects)
        run((s) => {
            editWorld(s, '100:1').active = false
            const prior = worldView(s)['100:4']
            putWorld(s, '100:4', { ...prior, active: false })
            s.worldObjects['100:4'].state_data.step++
            assert(!hasWorldDraft(s))
        })
        db.db.exec('DROP TRIGGER untouched')
        run((s) => {
            removeWorld(s, '101:3')
            putWorld(s, '101:3', row(3))
        })
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        const rows = again.load(1).state.worldObjects
        assert.deepEqual(Object.keys(rows), ['100:1', '100:4', '101:3'])
        assert.equal(rows['100:1'].active, false)
        assert.equal(rows['100:4'].state_data.step, 1)
        assert.equal(rows['100:4'].active, false)
    } finally {
        again.close()
    }
})
test('v5 elevator records one actual changed object and none on repeat while preserving nested state', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, session, game, call, state } = achievementFixture('sparse-elevator', file)
    try {
        const id = 1300843,
            key = '100:' + id
        store.transact(session.id, 0, (s) => {
            s.tasks = []
            s.world.map_id = 100
            s.worldObjects[key] = {
                obj_id: id,
                complete: false,
                state_data: { step: 0, children: [{ step: 3 }] },
                claims: {},
            }
        })
        const handler = game.handlers.get(9138)
        const touched = []
        game.handlers.set(9138, (c, r) => {
            assert(hasWorldDraft(c.state))
            const before = worldView(c.state)
            const result = handler(c, r)
            const after = worldView(c.state)
            touched.push(after === before ? [] : [...worldDelta(before, after)])
            return result
        })
        const use = () => call('WorldMapTakeElevator', { obj_id: id, floor: 1 })
        const first = use()
        assert(
            first.findIndex((p) => p.id === 9103) >= 0 &&
                first.findIndex((p) => p.id === 9103) < first.findIndex((p) => p.id === 9138),
        )
        assert(!use().some((p) => p.id === 9103))
        assert.deepEqual(touched, [[key], []])
        assert.deepEqual(state().worldObjects[key].state_data, { step: 1, children: [{ step: 3 }] })
    } finally {
        store.close()
    }
})
test('v5 rechecking an unchanged bridge keeps the entire map borrowed and still repairs a missing child clock', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, session, tables } = achievementFixture('v5-bridge', file)
    try {
        store.transact(session.id, 0, (s) => {
            s.worldObjects['100:902630'] = { obj_id: 902630, claims: { repair: { id: 10110, time: 100 } } }
            applyRepairVisuals(tables, s, 100, 902630)
        })
        const update = (fn) => store.transact(session.id, 0, fn, { managedRows: true })
        let child
        update((s) => {
            const before = worldView(s)
            const output = applyRepairVisuals(tables, s, 100, 902630)
            assert.equal(worldView(s), before)
            child = '100:' + output.find((row) => !row.active).obj_id
        })
        store.transact(session.id, 0, (s) => {
            delete s.worldObjects[child].time
        })
        update((s) => {
            const before = worldView(s)
            applyRepairVisuals(tables, s, 100, 902630)
            assert.deepEqual([...worldDelta(before, worldView(s))], [child])
            assert.equal(worldView(s)[child].time, 100)
        })
    } finally {
        store.close()
    }
})
test('v5 pet edits preserve old GUID lookups, copied descendants and legacy list mutations', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    initial.pets.push({ guid, hero_id: '0', gene_infos: [{ gene_id: 1 }] })
    const read = () => db.read(1, (s) => s.pets)
    const run = (fn) => db.transact(1, 0, fn, { managedRows: true })
    try {
        db.login('roster-a', () => initial)
        db.login('roster-b', () => ({ ...initial, player: { basic_info: { id: 2 } } }))
        const old = read()
        let retained
        run((s) => {
            assert.equal(petView(s), old)
            retained = editPet(s, guid)
            assert.equal(retained, editPet(s, guid))
            assert.equal(petView(s)[0], old[0])
            retained.gene_infos[0].gene_id = 2
            retained.hero_id = '88'
        })
        retained.gene_infos[0].gene_id = 3
        const after = read()
        assert.equal(findActor(old, guid).gene_infos[0].gene_id, 1)
        assert.equal(findActor(after, guid).gene_infos[0].gene_id, 2)
        assert.equal(after[0], old[0])
        assert.deepEqual(linkedPets(old), [])
        assert.deepEqual(linkedPets(after), [after[1]])
        assert.equal(db.read(2, (s) => findActor(s.pets, guid)).gene_infos[0].gene_id, 1)
        assert.throws(
            () =>
                run((s) => {
                    editPet(s, guid).guid = '4'
                }),
            /identity/,
        )
        run((s) => {
            editPet(s, guid).gene_infos[0].gene_id = 4
            s.pets[0].name = 'legacy'
            s.pets.reverse()
        })
        assert.equal(findActor(after, guid).gene_infos[0].gene_id, 2)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        const pets = again.load(1).state.pets
        assert.equal(pets[0].guid, guid)
        assert.equal(pets[0].gene_infos[0].gene_id, 4)
        assert.equal(pets[1].name, 'legacy')
    } finally {
        again.close()
    }
})
test('v5 feeding targets one pet and rolls back the fruit debit with a rejected DNA change', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, tables, session, call, state } = achievementFixture('v5-fruit', file)
    try {
        let guid, fruit
        store.transact(session.id, 0, (s) => {
            const [, target] = createPets(tables, s, 500002, 2)
            guid = target.guid
            target.auto_state = 1
            s.home.workStates = { version: 1, managed: { [guid]: 1 } }
            target.comprehension = initialPetComprehension(tables, 1001, () => 0)
            target.gene_infos = target.gene_infos.slice(0, 1)
            target.gene_state = 1
            fruit = tables
                .get('pet_feed_item')
                .find(
                    (f) =>
                        f.type === 3 &&
                        !target.gene_infos.some((g) => g.gene_id === f.dnaParam) &&
                        petGeneProjection(tables, f.dnaParam).mode === 'numeric',
                )
            addItems(s, [
                { itemid: fruit.id, itemnum: 1 },
                { itemid: 1700001, itemnum: 1 },
            ])
        })
        const pack = CombatLayout.prototype.pack,
            touched = []
        t.mock.method(CombatLayout.prototype, 'pack', function (id, s, revision, base) {
            const rows = base.collections.get('pets').value
            assert.equal(s.pets[0], rows[0])
            touched.push([...petDelta(rows, s.pets)])
            return pack.call(this, id, s, revision, base)
        })
        const feed = () => call('UseGeneFruitReq', { pet_id: guid, item_id: fruit.id, slot_pos: 0 })
        const before = state()
        store.db.exec(
            "CREATE TRIGGER reject_gene BEFORE UPDATE OF gene_infos ON pets BEGIN SELECT RAISE(ABORT,'reject gene');END",
        )
        assert.throws(feed, /reject gene/)
        assert.deepEqual(state(), before)
        store.db.exec('DROP TRIGGER reject_gene')
        feed()
        call('LvUpComprehension', { pet_id: guid, items: [{ item_id: 1700001, item_num: 1 }] })
        const after = state()
        assert.equal(after.pets[1].auto_state, 0)
        assert.equal(after.pets[1].gene_infos.at(-1).gene_id, fruit.dnaParam)
        assert.notDeepEqual(after.pets[1].comprehension, before.pets[1].comprehension)
        assert.deepEqual(touched, [[1], [1], [1]])
    } finally {
        store.close()
    }
})
test('v5 pet name, lock and skin requests edit only the selected row and roll back rejected SQL', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, session, tables, call, state } = achievementFixture('roster-protocol', file)
    const give = (args) => call('GMCommand', { command: Buffer.from('give ' + args).toString('base64') })
    try {
        const skin = tables.get('pet_skin').find((row) => row.isNormal === 0)
        give('5 ' + skin.kiboId + ' 2')
        give('37 ' + skin.id + ' 1')
        const old = store.read(session.id, (s) => s.pets)
        assert.equal(old.length, 2)
        const id = old[1].guid,
            name = Buffer.from('Pear').toString('base64')
        const pack = CombatLayout.prototype.pack,
            seen = []
        t.mock.method(CombatLayout.prototype, 'pack', function (account, s, revision, base) {
            const rows = base.collections.get('pets').value
            assert.equal(s.pets[0], rows[0])
            seen.push([...petDelta(rows, s.pets)])
            return pack.call(this, account, s, revision, base)
        })
        call('PetChangeName', { guid: id, pet_name: name })
        call('PetLock', { guid: id, lock_operate: true })
        const wear = () => call('WearPetSkin', { pet_guid: id, skin_id: skin.id })
        store.db.exec(
            "CREATE TRIGGER reject_skin BEFORE UPDATE OF wear_skin_id ON pets BEGIN SELECT RAISE(ABORT,'blocked skin');END",
        )
        assert.throws(wear, /blocked skin/)
        assert.notEqual(state().pets[1].wear_skin_id, skin.id)
        store.db.exec('DROP TRIGGER reject_skin')
        const packets = wear()
        assert(packets.findIndex((p) => p.id === 6517) < packets.findIndex((p) => p.id === 6548))
        const pet = state().pets[1]
        assert.equal(pet.pet_name, name)
        assert.equal(pet.is_lock, true)
        assert.equal(pet.wear_skin_id, skin.id)
        assert.deepEqual(seen, [[1], [1], [1], [1]])
    } finally {
        store.close()
    }
})
test('v5 unchanged pet JSON columns skip both encoders while changed, removed and reordered values survive reopen', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        data = seed()
    const pet = {
        guid,
        lv: 2,
        gene_infos: [{ gene_id: 1 }],
        comprehension: [{ level: 2 }],
        labor_infos: [{ level: 3 }],
        appearance: { a: 1, b: 2 },
    }
    data.pets = [pet]
    try {
        db.login('json-columns', () => data)
        const saved = db.read(1, (s) => s.pets[0])
        const stable = new Set([saved.comprehension, saved.labor_infos])
        let seen = 0
        const stringify = JSON.stringify
        const spy = t.mock.method(JSON, 'stringify', function (value, ...args) {
            if (stable.has(value)) seen++
            return stringify(value, ...args)
        })
        db.transact(
            1,
            6523,
            (s) => {
                const p = editPet(s, guid)
                stable.add(p.comprehension)
                stable.add(p.labor_infos)
                p.gene_infos[0].gene_id = 2
                p.appearance = { b: 2, a: 1 }
            },
            { managedRows: true },
        )
        spy.mock.restore()
        assert.equal(seen, 0)
        const current = db.read(1, (s) => s.pets[0])
        assert.equal(current.comprehension, saved.comprehension)
        assert.equal(current.labor_infos, saved.labor_infos)
        assert.equal(saved.gene_infos[0].gene_id, 1)
        db.transact(
            1,
            0,
            (s) => {
                s.pets[0].lv++
                delete s.pets[0].labor_infos
            },
            { defer: true },
        )
        await db.flushDeferred()
    } finally {
        await db.closeAsync()
    }
    const again = new Store(file)
    try {
        const after = again.load(1).state.pets[0]
        assert.equal(after.lv, 3)
        assert.equal(after.gene_infos[0].gene_id, 2)
        assert.deepEqual(after.comprehension, pet.comprehension)
        assert(!Object.hasOwn(after, 'labor_infos'))
        assert.deepEqual(Object.keys(after.appearance), ['b', 'a'])
    } finally {
        again.close()
    }
})
test('v5 updates one pet, preserves borrowed snapshots and rolls back sibling rows', (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5 })
    assert.equal(db.db.prepare("SELECT wr FROM pragma_table_list WHERE name='pets'").pluck().get(), 0)
    assert.deepEqual(db.db.prepare("SELECT name FROM pragma_table_info('pets') WHERE pk>0 ORDER BY pk").pluck().all(), [
        'account_id',
        'kind',
        'guid',
    ])
    const initial = seed()
    initial.pets.push({ guid, lv: 2, is_lock: false, gene_infos: [] })
    initial.worldObjects = { '100:1': { obj_id: 1, last_reward_step: null, active: true } }
    initial.storyWatches = {}
    initial.petHandbook = { 3: { pet_id: 3, colors: [] } }
    try {
        db.login('entity', () => initial)
        db.db.exec(`
            CREATE TRIGGER stable_genes BEFORE UPDATE OF gene_infos ON pets BEGIN SELECT RAISE(ABORT,'rewrote genes'); END;
            CREATE TRIGGER stable_y BEFORE UPDATE OF pos_y ON players BEGIN SELECT RAISE(ABORT,'rewrote y'); END;
            CREATE TRIGGER stable_sp BEFORE UPDATE OF sp ON combat_states BEGIN SELECT RAISE(ABORT,'rewrote sp'); END;`)
        db.db.exec(
            "CREATE TRIGGER untouched BEFORE UPDATE ON pets WHEN OLD.guid='9007199254740997' BEGIN SELECT RAISE(ABORT,'rewrote first pet'); END",
        )
        db.transact(1, 0, (s) => {
            s.pets[1].lv++
            delete s.pets[1].is_lock
            s.world.pos.x = 0
            s.combat.entities[guid].hp--
        })
        assert.equal(db.db.prepare('SELECT lv FROM pets WHERE guid=?').get(guid).lv, 3)
        db.db.exec(
            "CREATE TRIGGER reject_update BEFORE UPDATE ON world_objects BEGIN SELECT RAISE(ABORT,'world failed'); END",
        )
        assert.throws(
            () =>
                db.transact(1, 0, (s) => {
                    s.pets[1].lv++
                    s.worldObjects['100:1'].active = false
                }),
            /world failed/,
        )
        initial.pets[1].lv = 3
        delete initial.pets[1].is_lock
        initial.world.pos.x = 0
        initial.combat.entities[guid].hp--
        assert.deepEqual(db.load(1).state, initial)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, initial)
    } finally {
        again.close()
    }
})
test('v5 keeps asset identities, quantities and order receipts atomic', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    const state = seed()
    state.player.sbag_infos = {
        items: [
            { guid, itemid: 20, itemnum: 0, deadtime: 123 },
            { guid: '11', itemid: 20, itemnum: 4 },
        ],
    }
    state.player.soulessence_infos = { soulessences: [{ guid: 1, id: 10003 }] }
    state.ornaments = [{ guid: 1, id: 10004 }]
    state.player.group_mgrs = [
        { type: 1, groups: [{ id: 1, heros: [] }] },
        { type: 2, groups: [{ id: 1, group_name: 'a' }] },
    ]
    state.gacha = {
        history: [{ record_id: guid, pool_id: 9001, item: [] }],
        draw_receipts: { a: { pool: 9001, reply: {} } },
    }
    state.mall = { localOrders: { a: { product_id: 'x', count: 2 } } }
    try {
        db.login('assets', () => state)
        assert.deepEqual(db.load(1).state, state)
        assert.equal(db.db.prepare('SELECT quantity FROM items WHERE guid=?').get(guid).quantity, 0)
        assert.equal(db.db.prepare('SELECT record_id FROM gacha_history').get().record_id, guid)
        db.db.exec("CREATE TRIGGER fail_order BEFORE UPDATE ON mall BEGIN SELECT RAISE(ABORT,'failed order'); END")
        assert.throws(
            () =>
                db.transact(1, 0, (s) => {
                    s.player.sbag_infos.items[1].itemnum++
                    s.gacha.history = []
                    s.mall.localOrders.a.count++
                }),
            /failed order/,
        )
        assert.equal(db.db.prepare("SELECT quantity FROM items WHERE guid='11'").get().quantity, 4)
        assert.deepEqual(db.load(1).state, state)
    } finally {
        db.close()
    }
})
test('v5 progress sends dirty IDs across overlapping generations, rejected edits and worker retries', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    initial.journey = {
        targets: Object.fromEntries(Array.from({ length: 307 }, (_, i) => [i + 1, { value: 1, claimed: false }])),
    }
    const change = (key, value, fail = false) =>
        db.transact(
            1,
            10705,
            (s) => {
                observeRows(s, 'journey', 'targets', () => {
                    writableRows(s.journey, 'targets')[key] = { value, claimed: false }
                    return [key]
                })
                if (fail) throw Error('abort observer')
            },
            { defer: true, fork: (base) => ({ ...base }) },
        )
    try {
        db.login('progress', () => initial)
        const base = db.read(1, (s) => s.journey.targets)
        db.db.exec(
            "CREATE TRIGGER unrelated BEFORE UPDATE ON activities WHEN OLD.source_key='300' BEGIN SELECT RAISE(ABORT,'clean row'); END",
        )
        change(2, 4)
        const first = db.pending.get(1).state.journey.targets
        assert.deepEqual([...changedRows(base, first)], ['2'])
        assert.throws(() => change(3, 8, true), /abort observer/)
        const work = db.flushDeferred()
        change(2, 6)
        change(308, 9)
        const second = db.pending.get(1).state.journey.targets
        await work
        assert.deepEqual([...changedRows(first, second)].sort(), ['2', '308'])
        assert.equal(db.db.prepare("SELECT progress FROM activities WHERE source_key='2'").get().progress, 4)
        db.db.exec(
            "CREATE TRIGGER failed BEFORE INSERT ON activities WHEN NEW.source_key='308' BEGIN SELECT RAISE(ABORT,'fail'); END",
        )
        const failed = db.flushDeferred()
        change(5, 11)
        await assert.rejects(failed)
        db.db.exec('DROP TRIGGER failed')
        await db.flushDeferred()
        assert.equal(db.pending.size, 0)
        assert.equal(base[2].value, 1)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        const result = again.load(1).state.journey.targets
        assert.equal(Object.keys(result).length, 308)
        assert.deepEqual(
            [2, 3, 5, 308].map((i) => result[i].value),
            [6, 1, 11, 9],
        )
    } finally {
        again.close()
    }
})
test('v5 commission entry only registers the current map and rolls back failed scene inserts', (t) => {
    const f = materialServerFixture('v5-commission-map', { layoutVersion: 5 })
    try {
        const id = f.state().player.basic_info.id,
            map = f.catalog.get(9).scene.id
        f.store.transact(id, 0, (s) => {
            s.tasks = []
            s.entrust ??= { records: {}, starRewards: {}, nextInstanceId: 1 }
            s.entrust.records[8] = {
                entrust_id: 8,
                entrust_star: 3,
                success_time: '1790000000',
                group_id: 1,
                difficulty_id: 0,
                entrust_start_bit: 7,
                first_reward_claimed: true,
            }
            s.worldObjects[map + '0:1'] = { obj_id: 1, claims: { prior: true } }
            s.worldObjects[map + ':1'] = { obj_id: 1, active: false }
            s.worldObjects[map + ':987654321'] = { obj_id: 987654321, active: true }
        })
        const prior = f.store.read(id, (s) => s.worldObjects)
        const pack = CombatLayout.prototype.pack
        let keys
        t.mock.method(CombatLayout.prototype, 'pack', function (account, s, rev, base) {
            keys = worldDelta(base.collections.get('worldObjects').value, s.worldObjects)
            return pack.call(this, account, s, rev, base)
        })
        const enter = () => f.call('EnterEntrust', { entrust_id: 9 })
        f.store.db.exec(
            "CREATE TRIGGER fail_scene AFTER INSERT ON world_objects BEGIN SELECT RAISE(ABORT,'abort scene'); END",
        )
        assert.throws(enter, /abort scene/)
        assert.deepEqual(f.state().worldObjects, prior)
        f.store.db.exec('DROP TRIGGER fail_scene')
        enter()
        const state = f.state()
        assert.equal(state.world.map_id, map)
        assert.equal(state.worldObjects[map + ':987654321'], undefined)
        assert(state.worldObjects[map + ':1'].pos)
        assert.deepEqual(state.worldObjects[map + '0:1'], prior[map + '0:1'])
        const scene = Object.keys(state.worldObjects).filter((k) => k.startsWith(map + ':'))
        assert(scene.length > 0)
        assert.deepEqual(keys, new Set([...scene, map + ':987654321']))
        assert.deepEqual(Object.keys(state.worldObjects).slice(-scene.length), scene)
        assert.equal(prior[map + ':1'].active, false)
    } finally {
        f.close()
    }
})
test('v5 11073 writes only position and ground recovery unless another domain changed', async (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, session, call, state } = achievementFixture('movement-only', file)
    const id = session.id
    try {
        store.transact(id, 0, (s) => {
            s.world.pos = { x: 1, y: 2, z: 3 }
            delete s.world.scene_transition
            delete s.taskRangeSignals
            s.combat = {
                ...s.combat,
                map_id: s.world.map_id,
                energyTrace: [1],
                breakDamageElements: { 1: { count: 2 } },
            }
        })
        store.setOnline(id, true, session.token)
        const before = state(),
            control = before.player.group_mgrs.find((m) => m.type === 1).groups.find((g) => g.control)?.control
        assert(control)
        const move = (x) =>
            call('StateUpdate', {
                move_msg: {
                    map_id: before.world.map_id,
                    move: [
                        {
                            uuid: control,
                            info: {
                                pos: { x },
                                angle: x,
                                area_id: 9,
                                is_ground: 1,
                                timestamp: String(1800000000000 + x),
                            },
                        },
                    ],
                },
            })
        const full = t.mock.method(CombatLayout.prototype, 'pack')
        const fields = t.mock.method(CombatLayout.prototype, 'packFields')
        // A mixed draft can now use packFields for the non-movement part.
        const nonMovementPacks = () => full.mock.callCount() + fields.mock.callCount()
        move(10)
        await store.flushDeferred()
        assert.equal(full.mock.callCount(), 1)
        assert.equal(
            store.db.prepare("SELECT count(*) FROM combat_states WHERE entity_key='energyTrace'").pluck().get(),
            0,
        )
        full.mock.resetCalls()
        const posted = []
        const post = Worker.prototype.postMessage
        t.mock.method(Worker.prototype, 'postMessage', function (message, ...args) {
            if (message.rows) posted.push(message.rows[0].json)
            return post.call(this, message, ...args)
        })
        const last = store.playerById.get(id)
        store.db.exec(
            "CREATE TRIGGER no_header BEFORE UPDATE OF state ON players BEGIN SELECT RAISE(ABORT,'rewrote stable header'); END",
        )
        move(11)
        const first = store.flushDeferred()
        move(12)
        await first
        assert.equal(store.db.prepare('SELECT pos_x FROM players').pluck().get(), 11)
        await store.flushDeferred()
        assert.equal(full.mock.callCount(), 0)
        assert.equal(fields.mock.callCount(), 0)
        assert.deepEqual(posted, [null, null])
        assert.deepEqual(store.playerById.get(id), { state: last.state, revision: last.revision + 2 })
        store.db.exec('DROP TRIGGER no_header')
        const moved = state()
        assert.deepEqual(moved.world.pos, { x: 12, y: 0, z: 0 })
        assert.equal(moved.world.fall_recovery.ground.pos.x, 12)
        assert.equal(moved.world.angle, 1200)
        assert.equal(moved.world.fall_recovery.ground.angle, 1200)
        assert.equal(moved.world.area_id, 9)
        assert.deepEqual(moved.combat, before.combat)
        store.transact(
            id,
            0,
            (s) => {
                s.world.scene_transition = { command: 1 }
                s.mixedProgress = { count: 42 }
            },
            { defer: true },
        )
        move(13)
        await store.flushDeferred()
        assert.equal(typeof posted.at(-1), 'string')
        assert.equal(nonMovementPacks(), 1)
        assert.equal(fields.mock.callCount(), 1)
        assert.equal(state().world.scene_transition, undefined)
        assert.equal(state().mixedProgress.count, 42)
        store.transact(id, 0, (s) => {
            s.taskRangeSignals = { version: 1 }
        })
        move(14)
        await store.flushDeferred()
        assert.equal(state().taskRangeSignals, undefined)
        assert.equal(nonMovementPacks(), 3)
        move(15)
        store.db.exec(
            "CREATE TRIGGER block_position BEFORE UPDATE OF pos_x ON players BEGIN SELECT RAISE(ABORT,'blocked position'); END",
        )
        await assert.rejects(store.flushDeferred(), /blocked position/)
        assert.equal(store.db.prepare('SELECT pos_x FROM players').pluck().get(), 14)
        assert.equal(state().world.pos.x, 15)
        store.db.exec('DROP TRIGGER block_position')
        store.flushPending()
        assert.equal(nonMovementPacks(), 3)
        move(16)
        store.setOnline(id, false)
        await store.flushDeferred()
        assert.equal(nonMovementPacks(), 4)
        assert.equal(full.mock.callCount(), 3)
    } finally {
        store.close()
    }
    const again = new Store(file)
    try {
        const s = again.load(id).state
        assert.equal(s.world.pos.x, 16)
        assert.equal(s.world.angle, 1600)
        assert.equal(s.world.fall_recovery.ground.angle, 1600)
        assert.equal(s.world.fall_recovery.ground.pos.x, 16)
        assert.equal(s.mixedProgress.count, 42)
        assert.equal(s.combat.energyTrace, undefined)
        assert.equal(s.combat.breakDamageElements, undefined)
    } finally {
        again.close()
    }
})
test('v5 saves revision, profile and position in one guarded player update on both connections', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    try {
        db.login('combined-header', seed)
        db.db.exec(`CREATE TABLE header_log(rev INTEGER, name TEXT, x INTEGER);
            CREATE TRIGGER record_header AFTER UPDATE ON players BEGIN
                INSERT INTO header_log VALUES(NEW.revision, NEW.name, NEW.pos_x);
            END;
            CREATE TRIGGER no_y BEFORE UPDATE OF pos_y ON players BEGIN SELECT RAISE(ABORT,'unrelated y'); END;`)
        db.transact(1, 1, (s) => {
            s.player.basic_info.name = 'alpha'
            s.world.pos.x = 11
        })
        db.transact(
            1,
            2,
            (s) => {
                delete s.player.basic_info.name
                s.world.pos.x = 12
            },
            { defer: true },
        )
        await db.flushDeferred()
        assert.deepEqual(db.db.prepare('SELECT * FROM header_log ORDER BY rev').raw().all(), [
            [1, 'alpha', 11],
            [2, null, 12],
        ])
        assert.equal(db.load(1).state.player.basic_info.name, undefined)
    } finally {
        db.close()
    }
})
test('v5 failed preparation stops new deferred work and lets an unrelated owner retry without losing audit', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    let offline = true,
        calls = 0
    try {
        const a = db.login('prepare-a', () => ({ n: 1 })).id,
            b = db.login('prepare-b', () => ({ n: 2 })).id
        db.transact(
            a,
            10705,
            (s) => {
                s.n++
            },
            { defer: true, logDeferred: true },
        )
        db.transact(
            b,
            10705,
            (s) => {
                Object.defineProperty(s, 'n', {
                    enumerable: true,
                    get() {
                        if (offline) throw Error('failed preparing b')
                        return 3
                    },
                })
            },
            { defer: true, logDeferred: true },
        )
        await assert.rejects(async () => db.flushDeferred(), /failed preparing b/)
        assert.equal(db.playerById.get(a).revision, 0)
        assert.equal(db.requiresDrain(b), true)
        assert.deepEqual(db.storageStats().preparationFailures, [b])
        assert.throws(() => db.transact(b, 10705, () => calls++, { defer: true }), /failed preparing b/)
        assert.equal(calls, 0)
        await db.flushDeferred()
        assert.equal(db.playerById.get(a).revision, 1)
        assert.equal(db.playerById.get(b).revision, 0)
        assert.equal(db.pending.size, 1)
        await assert.rejects(db.closeAsync(), /failed preparing b/)
        offline = false
        await db.flushDeferred()
        assert.equal(db.load(b).state.n, 3)
        assert.equal(db.playerById.get(b).revision, 1)
        assert.equal(db.requiresDrain(b), false)
        assert.deepEqual(db.storageStats().preparationFailures, [])
        assert.equal(db.db.prepare('SELECT count(*) FROM request_log WHERE message_id=10705').pluck().get(), 2)
    } finally {
        offline = false
        db.close()
    }
})
test('v5 deferred constraints roll back the batch then retry independent owners without starving either side', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    const add = (id) => db.transact(id, 10705, (s) => s.n++, { defer: true, logDeferred: true })
    try {
        const [a, b, c] = ['one', 'two', 'three'].map((key) => db.login(key, () => ({ n: 0 })).id)
        db.db.exec(
            `CREATE TRIGGER reject_one BEFORE UPDATE ON players WHEN NEW.account_id=${b} BEGIN SELECT RAISE(ABORT,'constraint owner');END`,
        )
        // Deliberately use an insertion order different from the SQL save order.
        add(b)
        add(c)
        add(a)
        const batch = db.flushDeferred()
        add(c)
        await assert.rejects(batch, /constraint owner/)
        assert.deepEqual(db.storageStats().constraintFailures, [b])
        assert.deepEqual(
            [a, b, c].map((id) => db.playerById.get(id).revision),
            [0, 0, 0],
        )
        const audits = () =>
            db.db.prepare('SELECT account_id FROM request_log WHERE message_id=10705 ORDER BY rowid').pluck().all()
        assert.deepEqual(audits(), [])
        await db.flushDeferred()
        assert.deepEqual(
            [a, b, c].map((id) => db.playerById.get(id).revision),
            [1, 0, 1],
        )
        assert.deepEqual(audits(), [c, c, a])
        assert.equal(db.load(c).state.n, 2)
        add(a)
        await assert.rejects(db.flushDeferred(), /constraint owner/)
        assert.equal(db.pending.size, 2)
        await db.flushDeferred()
        assert.equal(db.pending.size, 1)
        assert.equal(db.load(a).state.n, 2)
        db.db.exec('DROP TRIGGER reject_one')
        await db.flushDeferred()
        assert.deepEqual(audits(), [c, c, a, a, b])
        assert.deepEqual(db.storageStats().constraintFailures, [])
        assert.equal(db.pending.size, 0)
        assert.equal(db.load(b).state.n, 1)
    } finally {
        db.db.exec('DROP TRIGGER IF EXISTS reject_one')
        await db.closeAsync()
    }
})
test('v5 revision conflict freezes only the stale owner and retries unrelated acknowledged work once', async (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5, exclusive: true, flushIntervalMs: 60000 })
    const add = (id) => db.transact(id, 10705, (s) => s.n++, { defer: true, logDeferred: true })
    try {
        const a = db.login('a', () => ({ n: 0 })).id,
            b = db.login('b', () => ({ n: 10 })).id
        add(a)
        add(b)
        db.db.prepare('UPDATE players SET revision=revision+1 WHERE account_id=?').run(b)
        const first = db.flushDeferred()
        add(a)
        add(b)
        await assert.rejects(first, /revision mismatch/)
        assert.equal(db.playerById.get(a).revision, 0)
        assert.equal(db.db.prepare('SELECT count(*) FROM request_log').pluck().get(), 0)
        const stale = db.pending.get(b)
        assert.deepEqual(db.storageStats().frozenAccounts, [b])
        let calls = 0
        for (const defer of [false, true])
            assert.throws(() => db.transact(b, 2, () => calls++, { defer }), /writes frozen/)
        assert.equal(calls, 0)
        assert.throws(
            () =>
                db.transact(a, 3, (s, tx) => {
                    s.n = 999
                    tx.editPlayer(b)
                }),
            /writes frozen/,
        )
        await db.flushDeferred()
        assert.equal(db.load(a).state.n, 2)
        assert.equal(db.playerById.get(a).revision, 1)
        assert.equal(db.db.prepare('SELECT count(*) FROM request_log WHERE account_id=?').pluck().get(a), 2)
        assert.equal(db.pending.get(b), stale)
        assert.equal(stale.state.n, 12)
        assert.equal(db.playerById.get(b).revision, 1)
        await assert.rejects(db.closeAsync(), /writes frozen/)
        assert.throws(() => new Store(file, { exclusive: true }), /already in use/)
    } finally {
        // Only the disposable fixture may explicitly abandon the quarantined draft.
        db.pending.clear()
        db.close()
    }
})
test('v5 synchronous revision conflict stops retries before the callback without freezing a rolled back sibling', (t) => {
    const store = new Store(fixture(t), { layoutVersion: 5 })
    try {
        const a = store.login('sync-a', () => ({ n: 0 })).id,
            b = store.login('sync-b', () => ({ n: 1 })).id
        for (const id of [a, b]) store.transact(id, 1, (s) => s.n++, { defer: true })
        store.db.prepare('UPDATE players SET revision=revision+1 WHERE account_id=?').run(b)
        assert.throws(() => store.flushPending(), /revision mismatch/)
        assert.equal(store.playerById.get(a).revision, 0)
        let invoked = false
        assert.throws(
            () =>
                store.transact(b, 2, () => {
                    invoked = true
                }),
            /writes frozen/,
        )
        assert.equal(invoked, false)
        store.transact(a, 3, (s) => s.n++)
        assert.equal(store.load(a).state.n, 2)
        assert.equal(store.pending.get(b).state.n, 2)
    } finally {
        store.pending.clear()
        store.close()
    }
})
test('v5 forced commit waits off the main thread, publishes once, checks ownership and keeps failed drafts private', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    let calls = 0
    const wait = Atomics.wait
    const update = (id, n, owner) =>
        db.transact(
            id,
            10705,
            (s) => {
                calls++
                s.n += n
                return s.n
            },
            { defer: true, logDeferred: true, commitOwner: owner, persistWhen: () => !!owner },
        )
    try {
        const a = db.login('a', () => ({ n: 0 })).id,
            b = db.login('b', () => ({ n: 100 })).id
        update(a, 1)
        Atomics.wait = () => {
            throw Error('blocked thread')
        }
        const first = db.flushDeferred()
        update(a, 2)
        const forced = update(a, 4, () => true)
        assert(db.waitingForCommit(a))
        assert.equal(db.load(a).state.n, 3)
        assert.equal(update(b, 1), 101)
        assert.equal(calls, 4)
        await first
        assert.equal(await forced, 7)
        assert.equal(db.load(a).revision, 2)
        assert.equal(db.load(a).state.n, 7)
        assert.equal(db.pending.has(a), false)
        assert.equal(db.db.prepare('SELECT count(*) FROM request_log WHERE account_id=?').pluck().get(a), 3)
        let live = true
        const second = db.flushDeferred()
        const stale = update(a, 8, () => live)
        live = false
        await Promise.all([second, assert.rejects(stale, /connection replaced/)])
        assert.equal(db.load(a).state.n, 7)
        db.db.exec(
            "CREATE TRIGGER reject_critical BEFORE UPDATE ON players WHEN NEW.account_id=1 AND NEW.revision=4 BEGIN SELECT RAISE(ABORT,'cancel critical');END",
        )
        update(a, 1)
        const third = db.flushDeferred()
        const bad = update(a, 10, () => true)
        await Promise.all([third, assert.rejects(bad, /cancel critical/)])
        assert.equal(db.load(a).state.n, 8)
        assert.equal(db.load(a).revision, 3)
        assert.equal(calls, 7)
    } finally {
        Atomics.wait = wait
        await db.closeAsync()
    }
})
test('v5 forced 10705 only updates the session after the older worker batch and durable edge succeed', async (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { game, store, session, protocol } = achievementFixture('forced-await', file)
    try {
        const pulse = {
            id: 10705,
            seq: 500,
            payload: protocol.encode(protocol.byId.get(10705).req, { base_time: '1800000000000', battle_info: [] }),
        }
        game.dispatch(session, pulse)
        const old = store.flushDeferred()
        const handler = game.handlers.get(10705)
        let calls = 0
        game.handlers.set(10705, (c, r) => {
            calls++
            const result = handler(c, r)
            c.state.combat.worldRewardRevision = (c.state.combat.worldRewardRevision ?? 0) + 1
            return result
        })
        session.combatEnergyWakeMs = 987
        const packets = game.dispatch(session, { ...pulse, seq: 501 }, () => true)
        assert(store.waitingForCommit(session.id))
        assert.equal(session.combatEnergyWakeMs, 987)
        await old
        assert(Array.isArray(await packets))
        assert.equal(session.combatEnergyWakeMs, 0)
        assert.equal(calls, 1)
        assert.equal(store.load(session.id).state.combat.worldRewardRevision, 1)
        assert.equal(store.pending.size, 0)
    } finally {
        await store.closeAsync()
    }
})
test('v5 async shutdown drains overlapping generations and retains ownership after a failed final save', async (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5, exclusive: true })
    const add = (id) =>
        db.transact(
            1,
            id,
            (s) => {
                s.combat.entities[guid].hp++
            },
            { defer: true, logDeferred: true },
        )
    const wait = Atomics.wait
    try {
        db.login('closing', seed)
        db.db.exec(
            "CREATE TRIGGER last_write BEFORE UPDATE ON players WHEN NEW.revision=2 BEGIN SELECT RAISE(ABORT,'last write'); END",
        )
        Atomics.wait = () => {
            throw Error('blocking wait on main thread')
        }
        add(10705)
        const first = db.flushDeferred()
        add(11073)
        await assert.rejects(db.closeAsync(), /last write/)
        await first
        assert.equal(db.playerById.get(1).revision, 1)
        assert.equal(db.pending.get(1).state.combat.entities[guid].hp, 102)
        assert.throws(() => new Store(file, { exclusive: true }), /already in use/)
        db.db.exec('DROP TRIGGER last_write')
        await db.closeAsync()
    } finally {
        Atomics.wait = wait
        if (db.db.open) db.close()
    }
    const reopened = new Store(file, { exclusive: true })
    try {
        assert.equal(reopened.load(1).state.combat.entities[guid].hp, 102)
        assert.equal(reopened.load(1).revision, 2)
        assert.deepEqual(
            reopened.db.prepare('SELECT message_id FROM request_log ORDER BY id').pluck().all(),
            [10705, 11073],
        )
    } finally {
        reopened.close()
    }
})
test('v5 prewarms a single writer after online admission and never publishes or saves on warmup', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    const workers = []
    const watch = (worker) => workers.push(worker)
    process.on('worker', watch)
    const turn = () => new Promise((resolve) => setImmediate(resolve))
    try {
        db.login('warm-a', seed)
        db.login('warm-b', () => ({ n: 0 }))
        db.setOnline(1, true, 'transient')
        db.setOnline(1, false)
        await turn()
        assert.equal(workers.length, 0)
        db.setOnline(1, true, 'owner')
        db.setOnline(2, true, 'another')
        assert.equal(workers.length, 0)
        await turn()
        await turn()
        assert.equal(workers.length, 1)
        assert.equal(db.activeFlush, undefined)
        assert.equal(db.playerById.get(1).revision, 0)
        assert.equal(db.db.prepare("SELECT count(*) FROM receipts WHERE domain='@commit'").pluck().get(), 0)
        db.transact(1, 10705, (s) => s.combat.entities[guid].hp--, { defer: true })
        await db.flushDeferred()
        assert.equal(db.playerById.get(1).revision, 1)
        assert.equal(db.load(1).state.combat.entities[guid].hp, 99)
        assert.equal(workers.length, 1)
    } finally {
        process.off('worker', watch)
        await db.closeAsync()
    }
})
test('v5 worker observes synchronous commits, schema changes and releases its handle on shutdown', async (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5, exclusive: true })
    const plus = () => db.transact(1, 10705, (s) => s.combat.entities[guid].hp++, { defer: true })
    try {
        db.login('reuse', seed)
        plus()
        await db.flushDeferred()
        db.transact(1, 0, (s) => s.combat.entities[guid].hp++)
        plus()
        await db.flushDeferred()
        db.db.exec("CREATE TRIGGER failed BEFORE UPDATE ON combat_states BEGIN SELECT RAISE(ABORT,'stale writer'); END")
        plus()
        await assert.rejects(db.flushDeferred(), /stale writer/)
        db.db.exec('DROP TRIGGER failed')
        await db.flushDeferred()
        assert.equal(db.db.prepare("SELECT to_revision FROM receipts WHERE domain='@commit'").get().to_revision, 4)
    } finally {
        db.close()
    }
    fs.renameSync(file, file + '.reopen')
    const again = new Store(file + '.reopen')
    try {
        assert.equal(again.load(1).state.combat.entities[guid].hp, 104)
    } finally {
        again.close()
    }
})
test('v5 sliced preparation pins the submitted generation across later edits and a connection change', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    const write = (id, n) =>
        db.transact(
            id,
            10705,
            (s) => {
                s.world.pos.x = n
                s.combat.energyTrace = [n]
            },
            { defer: true, logDeferred: true },
        )
    const readX = () => db.db.prepare('SELECT pos_x FROM players ORDER BY account_id').pluck().all()
    try {
        for (let id = 1; id <= 6; id++) {
            db.login('slice-' + id, () => ({ world: { map_id: 100, pos: { x: 0 } }, combat: { map_id: 100 } }))
            db.setOnline(id, true, 'session-' + id)
            write(id, 1)
        }
        const first = db.flushDeferred()
        assert.equal(db.flushDeferred(), first)
        assert(db.storageStats().inFlight.preparing >= 2)
        assert.deepEqual(readX(), [0, 0, 0, 0, 0, 0])
        write(6, 2)
        db.setOnline(6, true, 'new-session')
        await first
        assert.deepEqual(readX(), [1, 1, 1, 1, 1, 1])
        assert.equal(
            db.db.prepare("SELECT count(*) FROM combat_states WHERE entity_key='energyTrace'").pluck().get(),
            0,
        )
        assert.equal(db.pending.size, 1)
        assert.equal(db.load(6).state.world.pos.x, 2)
        assert.equal(db.load(6).state.combat.energyTrace, undefined)
        for (let id = 1; id <= 5; id++) write(id, 2)
        db.db.exec(
            "CREATE TRIGGER stop_slice BEFORE UPDATE ON players WHEN NEW.account_id=5 BEGIN SELECT RAISE(ABORT,'abort slice'); END",
        )
        await assert.rejects(db.flushDeferred(), /abort slice/)
        assert.deepEqual(readX(), [1, 1, 1, 1, 1, 1])
        assert.equal(db.pending.size, 6)
        db.db.exec('DROP TRIGGER stop_slice')
        const retry = db.flushDeferred()
        assert(db.storageStats().inFlight.preparing > 0)
        db.flushPending()
        await retry
        await new Promise((resolve) => setImmediate(resolve))
        assert.deepEqual(readX(), [2, 2, 2, 2, 2, 2])
        assert.equal(db.db.prepare('SELECT count(*) FROM request_log WHERE message_id=10705').pluck().get(), 12)
        assert.equal(db.pending.size, 0)
    } finally {
        db.close()
    }
})
test('v5 dirty owner limit seals early, keeps G2 isolated and refuses excess work before the callback', async (t) => {
    const file = fixture(t)
    assert.throws(() => new Store(file, { layoutVersion: 5, maxPendingAccounts: 0 }), /Invalid pending/)
    const db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000, maxPendingAccounts: 4 })
    let calls = 0
    const add = (id) =>
        db.transact(
            id,
            10705,
            (s) => {
                calls++
                s.n++
            },
            { defer: true, logDeferred: true },
        )
    try {
        for (let i = 1; i <= 5; i++) db.login('owner-' + i, () => ({ n: i }))
        add(1)
        await Promise.resolve()
        assert.equal(db.activeFlush, undefined)
        add(2)
        await Promise.resolve()
        const first = db.activeFlush
        assert(first)
        add(3)
        add(4)
        assert(db.deferredFull(5))
        assert.throws(() => add(5), { code: ErrorCode.SysBusy })
        assert.equal(calls, 4)
        assert.equal(db.storageStats().pendingLimit, 4)
        add(1)
        await first
        assert.equal(db.pending.size, 3)
        assert.equal(db.load(1).state.n, 3)
        assert.equal(db.playerById.get(1).revision, 1)
        assert.equal(db.playerById.get(3).revision, 0)
        assert(!db.deferredFull(5))
        add(5)
        await db.closeAsync()
    } finally {
        if (db.db.open) db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(
            [1, 2, 3, 4, 5].map((id) => again.load(id).state.n),
            [3, 3, 4, 5, 6],
        )
        assert.equal(again.db.prepare('SELECT count(*) FROM request_log WHERE message_id=10705').pluck().get(), 6)
    } finally {
        again.close()
    }
})
test('v5 log pressure keeps every acknowledged entry and stops before invoking a blocked edit', async (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5, flushIntervalMs: 60000 })
    try {
        db.login('log', () => ({ count: 0 }))
        let calls = 0
        const add = (n) =>
            db.transact(
                1,
                n,
                (s) => {
                    calls++
                    s.count++
                },
                { defer: true, logDeferred: true },
            )
        for (let i = 1; i <= 256; i++) add(i)
        db.db.exec("CREATE TRIGGER fail_log BEFORE INSERT ON request_log BEGIN SELECT RAISE(ABORT,'log blocked'); END")
        assert.throws(() => add(257), /log blocked/)
        assert.equal(calls, 256)
        assert.equal(db.pending.get(1).logs.length, 256)
        await assert.rejects(db.flushDeferred(), /log blocked/)
        assert.throws(
            () =>
                db.transact(
                    1,
                    10,
                    () => {
                        calls++
                    },
                    { defer: true },
                ),
            /log blocked/,
        )
        assert.equal(calls, 256)
        assert.equal(db.db.prepare('SELECT count(*) AS n FROM request_log').get().n, 0)
        db.db.exec('DROP TRIGGER fail_log')
        const peer = db.login('unrelated', () => ({ count: 0 })).id
        db.transact(peer, 1, (s) => s.count++, { defer: true })
        const saved = db.pending.get(peer)
        assert.throws(() => db.db.transaction(() => db.flushPending())(), /inside a transaction/)
        add(257)
        assert.equal(db.pending.get(peer), saved)
        await db.flushDeferred()
        assert.equal(db.load(1).state.count, 257)
        assert.deepEqual(
            db.db.prepare('SELECT message_id FROM request_log ORDER BY id').pluck().all(),
            Array.from({ length: 257 }, (_, i) => i + 1),
        )
    } finally {
        db.close()
    }
})
test('v5 reuses committed task and preview dictionaries but never shares mutable edits', async (t) => {
    const file = fixture(t),
        store = new Store(file, { layoutVersion: 5 })
    const data = seed()
    data.taskAfterReceipts = { b: [{ itemnum: 1 }], a: [] }
    data.taskEvents = { a: 1, b: 2 }
    data.petCatchPreviews = { id: { level: 1 } }
    data.petHandbookCastReceipts = ['x', 'y']
    try {
        store.login('cache', () => data)
        const first = store.read(1, (s) => s.taskAfterReceipts)
        const move = () =>
            store.transact(
                1,
                11073,
                (s) => {
                    s.world.pos.x++
                },
                { defer: true, fork: (b) => ({ ...b, world: structuredClone(b.world) }) },
            )
        move()
        await store.flushDeferred()
        assert.equal(
            store.read(1, (s) => s.taskAfterReceipts),
            first,
        )
        const detached = store.load(1).state
        detached.taskAfterReceipts.b[0].itemnum = 99
        assert.equal(first.b[0].itemnum, 1)
        store.transact(1, 0, (s) => {
            delete s.taskEvents
            s.petCatchPreviews = {}
            s.taskAfterReceipts = { a: [], b: [{ itemnum: 3 }] }
            s.petHandbookCastReceipts.shift()
        })
    } finally {
        store.close()
    }
    const again = new Store(file)
    try {
        const state = again.load(1).state
        assert.deepEqual(Object.keys(state.taskAfterReceipts), ['a', 'b'])
        assert.equal(state.taskAfterReceipts.b[0].itemnum, 3)
        assert.deepEqual(state.petCatchPreviews, {})
        assert.deepEqual(state.petHandbookCastReceipts, ['y'])
        assert(!Object.hasOwn(state, 'taskEvents'))
    } finally {
        again.close()
    }
})
test('v5 roster index belongs to an immutable published array, not an account or a reused GUID', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    try {
        db.login('roster', () => ({
            pets: [
                { guid, hero_id: '0' },
                { guid: '42', hero_id: '9' },
            ],
        }))
        const before = db.read(1, (s) => s.pets)
        assert.equal(findActor(before, guid), before[0])
        assert.deepEqual(linkedPets(before), [before[1]])
        db.transact(1, 0, (s) => {
            s.pets[0].hero_id = '10'
            s.pets.splice(1, 1)
            assert.equal(findActor(s.pets, '42'), undefined)
        })
        db.read(1, (s) => {
            assert.equal(findActor(s.pets, '42'), undefined)
            assert.equal(findActor(s.pets, guid), s.pets[0])
            assert.deepEqual(linkedPets(s.pets), [s.pets[0]])
        })
        assert.equal(findActor(before, '42'), before[1])
        assert.equal(findActor(before, guid).hero_id, '0')
    } finally {
        db.close()
    }
})
test('v5 outer rollback cannot discard pending player progress or publish a nested edit', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    try {
        const a = db.login('outer', () => ({ count: 0 })).id,
            b = db.login('peer', () => ({ count: 0 })).id
        db.transact(a, 10705, (s) => s.count++, { defer: true, logDeferred: true })
        const pending = db.pending.get(a),
            token = db.readCacheToken(a)
        let calls = 0
        const edit = (s) => {
            calls++
            s.count++
        }
        assert.throws(
            db.db.transaction(() => {
                db.transact(a, 1, edit)
                throw Error('outer rollback')
            }),
            /nested player transaction/,
        )
        assert.equal(db.pending.get(a), pending)
        assert.equal(db.readCacheToken(a), token)
        assert.equal(db.load(a).state.count, 1)
        assert.throws(
            () => db.transact(a, 2, () => db.transact(b, 3, edit, { defer: true })),
            /nested player transaction/,
        )
        assert.equal(calls, 0)
        assert.equal(db.pending.has(b), false)
        db.transact(a, 4, (state, tx) => {
            state.count++
            tx.editPlayer(b).count++
        })
        assert.deepEqual([db.load(a).state.count, db.load(b).state.count], [2, 1])
        assert.deepEqual(db.db.prepare('SELECT message_id FROM request_log ORDER BY id').pluck().all(), [10705, 4, 4])
    } finally {
        db.close()
    }
})
test('v5 missing worker ACK verifies every ordered member and related transactions keep audit order', async (t) => {
    const store = new Store(fixture(t), { layoutVersion: 5 })
    try {
        for (const name of ['one', 'two']) store.login(name, () => ({ value: 0 }))
        store.db.exec(`CREATE TABLE writes(id INTEGER PRIMARY KEY,owner INTEGER);
        CREATE TRIGGER record_order AFTER UPDATE OF revision ON players BEGIN INSERT INTO writes(owner) VALUES(NEW.account_id); END`)
        const rows = [
            { id: 2, revision: 0 },
            { id: 1, revision: 0 },
        ]
        for (const { id } of rows) store.transact(id, 10705, (s) => s.value++, { defer: true, logDeferred: true })
        const post = Worker.prototype.postMessage
        let sent
        try {
            Worker.prototype.postMessage = function (message, ...rest) {
                if (message.rows) sent = structuredClone(message.rows)
                return post.call(this, message, ...rest)
            }
            await store.flushDeferred()
        } finally {
            Worker.prototype.postMessage = post
        }
        const { batch_id } = store.db.prepare("SELECT batch_id FROM receipts WHERE domain='@commit'").get()
        assert(batchCommitted(store.db, sent, batch_id, true))
        assert(!batchCommitted(store.db, [sent[1]], batch_id, true))
        assert(!batchCommitted(store.db, sent, 'other', true))
        assert(!batchCommitted(store.db, sent.slice().reverse(), batch_id, true))
        const altered = structuredClone(sent)
        altered[0].logs[0].messageId++
        assert(!batchCommitted(store.db, altered, batch_id, true))
        altered[0].logs[0].messageId--
        altered[0].changes.rows[0][3] = '1234'
        assert(!batchCommitted(store.db, altered, batch_id, true))
        store.db.prepare("DELETE FROM receipts WHERE domain='@commit' AND account_id=2").run()
        assert(!batchCommitted(store.db, sent, batch_id, true))
        store.transact(2, 100, (s, tx) => {
            s.value++
            tx.editPlayer(1).value++
        })
        assert.deepEqual(store.db.prepare('SELECT owner FROM writes ORDER BY id').pluck().all(), [1, 2, 1, 2])
        assert.deepEqual(store.db.prepare('SELECT account_id FROM request_log ORDER BY id').pluck().all(), [2, 1, 2, 1])
    } finally {
        store.close()
    }
})
test('v5 keeps world metadata and each map respawn index in world_progress across rollback and reopen', async (t) => {
    const file = fixture(t)
    const initial = {
        ...seed(),
        worldEventAdmissionOrder: 0,
        worldHabitatRuntime: { version: 1, map_id: 100, scene_epoch: 2 },
        worldDailyCollectionClock: { version: 1, next_time: 123 },
        worldEnemyRespawns: {
            version: 1,
            revision: 2,
            entries: {},
            by_map: { 100: [guid], 101: [] },
            pending_maps: [100],
            blocked_maps: [],
            unknown: null,
        },
        worldObjectAoi: { agents: {}, scene: { map_id: 100 }, connection_hash: 'test' },
        ecology: { visible: [5, 3], events: {}, refreshed_at: 10 },
        exploration: { map_info: [], mission_info: [] },
        sceneFirstVisits: { maps: { 100: { time: 1 } } },
        regionalPuzzleExploration: { entries: {} },
    }
    const db = new Store(file, { layoutVersion: 5 })
    const edit = (s) => {
        s.worldEnemyRespawns.by_map[101].push(guid)
        s.worldEventAdmissionOrder++
    }
    try {
        db.login('world-metadata', () => initial)
        assert.equal(
            db.db.prepare("SELECT scene_epoch FROM world_progress WHERE kind='worldHabitatRuntime'").pluck().get(),
            2,
        )
        assert.equal(
            db.db
                .prepare(
                    "SELECT count(*) FROM player_extensions WHERE source_key IN ('worldEnemyRespawns','worldDailyCollectionClock','ecology')",
                )
                .pluck()
                .get(),
            0,
        )
        db.db.exec(`CREATE TABLE writes(kind,k);
        CREATE TRIGGER world_updates AFTER UPDATE ON world_progress BEGIN INSERT INTO writes VALUES(NEW.kind,NEW.source_key);END;
        CREATE TRIGGER fail_order AFTER UPDATE ON world_progress WHEN NEW.kind='worldEventAdmissionOrder' BEGIN SELECT RAISE(ABORT,'order failed'); END`)
        assert.throws(() => db.transact(1, 0, edit), /order failed/)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER fail_order')
        db.transact(1, 0, edit, { defer: true })
        await db.flushDeferred()
        assert.deepEqual(db.db.prepare('SELECT * FROM writes ORDER BY kind').raw().all(), [
            ['worldEnemyRespawns.by_map', '101'],
            ['worldEventAdmissionOrder', 'head'],
        ])
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        edit(initial)
        assert.deepEqual(reopened.load(1).state, initial)
    } finally {
        reopened.close()
    }
})
test('v5 splits capture, tracking, completion and Pami facts by their original owner keys', async (t) => {
    const file = fixture(t),
        source = new Store(file, { layoutVersion: 4 }),
        target = file + '.v5',
        back = file + '.v4'
    const initial = seed()
    initial.petCatchCards = { 1: { state: 'reserved' }, 2: { state: 'used', result_guid: guid } }
    initial.captureTalentProgress = { version: 1, captures: { [guid]: { talent_id: 4 }, 2: { talent_id: 3 } } }
    initial.pamiMail = { version: 1, letters: { 1: { reply: [] }, 2: { reply: [{ text_id: 1 }] } } }
    initial.playableCompletionProgress = { entries: { a: { score: 1 }, b: { score: 2 } } }
    initial.petTrackingDeaths = { 100: { [guid]: { time: 2 } }, 101: { [guid]: { time: 3 } }, 102: {}, unknown: null }
    initial.battleMessageProgress = {
        version: 1,
        values: { 3002: 1, 3003: 0 },
        sources: { 3002: { generation: 2 }, 3003: { generation: 1 } },
    }
    initial.petPuzzleProgress = {
        version: 1,
        facts: { 'world:102:300003': { petGuid: guid, time: 1 }, other: { time: 2 } },
    }
    initial.petHandbookBonuses = { own: { 500001: { 2001: 16 }, 500002: { 2001: 16 } }, elements: {}, unknown: null }
    try {
        source.login('facts', () => initial)
    } finally {
        source.close()
    }
    await migrateStorage(file, target)
    const db = new Store(target)
    const edit = (s) => {
        s.petCatchCards[1].state = 'refunded'
        s.pamiMail.letters[1].reply.push({ text_id: 3 })
        s.playableCompletionProgress.entries.a.score++
        s.captureTalentProgress.captures[2].talent_id = 2
        s.petTrackingDeaths[101][guid].time++
        s.battleMessageProgress.values[3003] = 1
        s.battleMessageProgress.sources[3003].generation++
        s.petPuzzleProgress.facts['world:102:300003'].time++
        s.petHandbookBonuses.own[500002][2001]++
    }
    try {
        const old = db.read(1, (s) => s)
        const get = () => db.db.prepare('SELECT ns,k FROM edits ORDER BY ns').raw().all()
        db.db.exec(`CREATE TABLE edits(ns TEXT,k TEXT);
        CREATE TRIGGER track_ext AFTER UPDATE ON player_extensions BEGIN INSERT INTO edits VALUES(NEW.namespace,NEW.source_key); END;
        CREATE TRIGGER fail_history AFTER UPDATE ON player_extensions WHEN NEW.namespace='ext.pamiMail.letters' BEGIN SELECT RAISE(ABORT,'blocked letter'); END`)
        assert.throws(() => db.transact(1, 0, edit), /blocked letter/)
        assert.deepEqual(get(), [])
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER fail_history')
        db.transact(1, 0, edit, { defer: true })
        await db.flushDeferred()
        assert.deepEqual(get(), [
            ['ext.battleMessageProgress.sources', '3003'],
            ['ext.battleMessageProgress.values', '3003'],
            ['ext.captureTalentProgress.captures', '2'],
            ['ext.catchCards', '1'],
            ['ext.pamiMail.letters', '1'],
            ['ext.petHandbookBonuses.own', '500002'],
            ['ext.petPuzzleProgress.facts', 'world:102:300003'],
            ['ext.petTrackingDeaths:101', guid],
            ['ext.playableCompletionProgress.entries', 'a'],
        ])
        assert.deepEqual(
            db.db
                .prepare(
                    "SELECT source_key,counter_value FROM player_extensions WHERE namespace='ext.battleMessageProgress.values' ORDER BY source_key",
                )
                .raw()
                .all(),
            [
                ['3002', 1],
                ['3003', 1],
            ],
        )
        assert.deepEqual(old, initial)
        edit(initial)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER track_ext; DROP TABLE edits')
    } finally {
        await db.closeAsync()
    }
    await migrateStorage(target, back, { reverse: true })
    const restored = new Store(back)
    try {
        assert.deepEqual(restored.load(1).state, initial)
    } finally {
        restored.close()
    }
})
test('v5 cold login reads only local presentation rows and batches cross-map lookup at one revision', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    const id = String((3n << 56n) | 900n)
    state.combatEnemyPresentations = Object.fromEntries(
        [100, 101, 102, 103].map((map) => [map, { [id]: { runtimeEpoch: 3, pack_id: map } }]),
    )
    try {
        db.login('map-windows', () => state)
    } finally {
        db.close()
    }
    const cold = new Store(file)
    try {
        const proto = Object.getPrototypeOf(cold.db.prepare('SELECT 1')),
            all = proto.all,
            reads = []
        t.mock.method(proto, 'all', function (...args) {
            const result = all.apply(this, args)
            if (
                this.database === cold.db &&
                this.source.startsWith(
                    'SELECT kind,entity_key,ordinal,payload,map_id,runtime_epoch,pack_id FROM combat_states',
                )
            )
                reads.push(result.length)
            return result
        })
        cold.login('map-windows', seed, { identityOnly: true })
        cold.setOnline(1, true, 'maps')
        assert.deepEqual(reads, [1])
        cold.transact(
            1,
            0,
            (s) => {
                rememberCombatEnemyPresentation(s, id, 900)
            },
            { managedRows: true },
        )
        assert.deepEqual(reads, [1])
        const held = cold.read(1, (s) => s.combatEnemyPresentations, { cacheKey: {} })
        assert.equal(held[100][id].pack_id, 900)
        assert.deepEqual(reads, [1])
        cold.db.exec('SAVEPOINT switched; UPDATE players SET revision=revision+1 WHERE account_id=1')
        try {
            assert.throws(() => held[101], /Stale enemy presentation history/)
        } finally {
            cold.db.exec('ROLLBACK TO switched; RELEASE switched')
        }
        assert.equal(held[101][id].pack_id, 101)
        assert.equal(held[103][id].pack_id, 103)
        assert.deepEqual(reads, [1, 0, 3])
        cold.transact(
            1,
            0,
            (s) => {
                delete s.combatEnemyPresentations[102]
            },
            { managedRows: true },
        )
        assert.equal(held[102][id].pack_id, 102)
        assert.equal(cold.load(1).state.combatEnemyPresentations[102], undefined)
    } finally {
        cold.close()
    }
})
test('v5 historical enemy maps stay isolated across untouched saves, nested changes and deletes', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    initial.combatEnemyPresentations = {
        100: { [guid]: { runtimeEpoch: 3, pack_id: 7 } },
        101: { [guid]: { runtimeEpoch: 4, pack_id: 8 } },
        102: { [guid]: { runtimeEpoch: 5, pack_id: 9, legacy: { n: 8 } } },
        103: {},
    }
    try {
        db.login('mapped', () => initial)
    } finally {
        db.close()
    }
    const store = new Store(file)
    try {
        const layout = new CombatLayout(store.db)
        const row = store.playerById.get(1)
        const verified = layout.validateLogin(1, row)
        const remote = verified.groups.get('enemyPresentation:101')
        assert.equal(remote.pending, true)
        assert.equal(verified.groups.get('enemyPresentation:102').pending, false)
        const draft = JSON.parse(row.state)
        layout.restore(1, row, draft, false, { managedRows: true })
        draft.combatEnemyPresentations[100][guid].runtimeEpoch++
        const snapshot = layout.pack(1, draft, row.revision, verified)
        assert.equal(snapshot.index.groups.get('enemyPresentation:101'), remote)
        assert.equal(remote.pending, true)
        assert.equal(verified.groups.get('enemyPresentation:100').pending, false)
        store.login('mapped', seed, { identityOnly: true })
        store.setOnline(1, true, 'map-reader')
        const held = store.read(1, (s) => s.combatEnemyPresentations)
        const edit = (s) => {
            s.combatEnemyPresentations[100][guid].runtimeEpoch++
            s.combatEnemyPresentations[102][guid].legacy.n++
            delete s.combatEnemyPresentations[103]
        }
        store.db.exec(
            "CREATE TEMP TRIGGER guard_map BEFORE UPDATE ON combat_states WHEN OLD.map_id=101 BEGIN SELECT RAISE(ABORT,'wrote untouched map'); END",
        )
        assert.throws(
            () =>
                store.transact(
                    1,
                    0,
                    (s) => {
                        edit(s)
                        throw Error('discard map draft')
                    },
                    { managedRows: true },
                ),
            /discard map draft/,
        )
        store.transact(1, 0, edit, { managedRows: true, defer: true })
        await store.flushDeferred()
        assert.deepEqual(held, initial.combatEnemyPresentations)
        edit(initial)
        assert.deepEqual(store.load(1).state, initial)
        store.transact(
            1,
            0,
            (s) => {
                delete s.combatEnemyPresentations[100]
            },
            { managedRows: true },
        )
        delete initial.combatEnemyPresentations[100]
    } finally {
        await store.closeAsync()
    }
    const check = new Store(file)
    try {
        assert.deepEqual(check.load(1).state, initial)
    } finally {
        check.close()
    }
})
test('v5 presentation edits keep sparse ordinals and append multiple actors without rewriting siblings', (t) => {
    const file = fixture(t),
        state = seed()
    const ids = [1n, 2n, 3n, 4n].map((i) => String((3n << 56n) + i))
    state.combatEnemyPresentations = {
        100: { [ids[0]]: { runtimeEpoch: 4, pack_id: 1 }, [ids[1]]: { runtimeEpoch: 4, pack_id: 2 } },
    }
    const initial = new Store(file, { layoutVersion: 5 })
    try {
        initial.login('sparse-actors', () => state)
        initial.db
            .prepare("UPDATE combat_states SET ordinal=12 WHERE kind='enemyPresentation:100' AND entity_key=?")
            .run(ids[1])
    } finally {
        initial.close()
    }
    const db = new Store(file)
    try {
        db.setOnline(1, true, 'sparse-actors')
        db.db.exec(
            "CREATE TRIGGER untouched_actor BEFORE UPDATE ON combat_states WHEN OLD.kind='enemyPresentation:100' AND OLD.ordinal=0 BEGIN SELECT RAISE(ABORT,'sibling'); END",
        )
        const run = (fn) => db.transact(1, 11234, fn, { local: true, managedRows: true })
        run((s) => {
            rememberCombatEnemyPresentation(s, ids[2], 3)
            rememberCombatEnemyPresentation(s, ids[1], 5)
            rememberCombatEnemyPresentation(s, ids[3], 4)
        })
        assert.deepEqual(
            db.db
                .prepare(
                    "SELECT ordinal,pack_id FROM combat_states WHERE kind='enemyPresentation:100' ORDER BY ordinal",
                )
                .raw()
                .all(),
            [
                [0, 1],
                [12, 5],
                [13, 3],
                [14, 4],
            ],
        )
        assert.throws(
            () =>
                run((s) => {
                    rememberCombatEnemyPresentation(s, ids[1], 6)
                    throw Error('abort')
                }),
            /abort/,
        )
        assert.equal(db.load(1).state.combatEnemyPresentations[100][ids[1]].pack_id, 5)
    } finally {
        db.close()
    }
    const reopened = new Store(file)
    try {
        assert.deepEqual(Object.keys(reopened.load(1).state.combatEnemyPresentations[100]), ids)
    } finally {
        reopened.close()
    }
})
test('v5 separates enemy presentations per map, exact high water and acquisition counters', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        state = seed()
    state.combatEnemyPresentations = {
        100: { [guid]: { runtimeEpoch: 3, pack_id: 17 } },
        101: { [guid]: { runtimeEpoch: 4, pack_id: 9 } },
    }
    state.itemAcquisitionCounts = { '3:42': 0, '13:42': 2 }
    state.combatReportHighWaterMs = '9007199254740993'
    state.petGuidMigration = { aliases: { 1: guid }, sources: [{ id: 2 }], version: 1 }
    try {
        db.login('actors', () => state)
        db.db.exec(
            "CREATE TRIGGER old_map BEFORE UPDATE ON combat_states WHEN OLD.map_id=100 BEGIN SELECT RAISE(ABORT,'updated unrelated map'); END",
        )
        db.transact(1, 0, (s) => {
            s.combatEnemyPresentations[101][guid].runtimeEpoch++
            s.itemAcquisitionCounts['13:42']++
        })
        state.combatEnemyPresentations[101][guid].runtimeEpoch++
        state.itemAcquisitionCounts['13:42']++
        assert.equal(
            db.db.prepare('SELECT runtime_epoch FROM combat_states WHERE map_id=101 AND entity_key=?').get(guid)
                .runtime_epoch,
            5,
        )
        assert.equal(
            db.db.prepare("SELECT counter_value FROM player_extensions WHERE source_key='13:42'").get().counter_value,
            3,
        )
        assert.equal(
            db.db.prepare("SELECT high_water_ms FROM combat_states WHERE entity_key='combatReportHighWaterMs'").get()
                .high_water_ms,
            state.combatReportHighWaterMs,
        )
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
        const sql = again.db
        sql.prepare("UPDATE combat_states SET map_id=102 WHERE kind='enemyPresentation:101' AND entity_key=?").run(guid)
        const reader = new CombatLayout(sql)
        assert.throws(() => reader.validateLogin(1, again.playerById.get(1)), /Presentation map mismatch/)
    } finally {
        again.close()
    }
})
test('v5 recasts track just the changed skill, isolate failures and preserve older cooldown snapshots', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        state = seed()
    const skills = { 7: { skill_id: 7, charge_count: 2 }, 8: { skill_id: 8, charge_count: 3 } }
    state.combat.heroCooldowns = { version: 1, actors: { [guid]: skills } }
    const read = (s) => s.combat.heroCooldowns.actors[guid]
    const update = (count, fail = false) =>
        db.transact(
            1,
            0,
            (s) => {
                const base = read(s)
                const next = replaceCooldown(base, 7, { ...base[7], charge_count: count })
                assert.deepEqual([...changedRows(base, next)], ['7'])
                assert.equal(next[8], base[8])
                s.combat.heroCooldowns = { version: 1, actors: { [guid]: next } }
                if (fail) throw Error('rollback recast')
            },
            { defer: true, fork: (b) => ({ ...b, combat: { ...b.combat } }) },
        )
    try {
        db.login('recast', () => state)
        const before = db.read(1, read)
        update(1)
        assert.throws(() => update(0, true), /rollback recast/)
        assert.equal(db.load(1).state.combat.heroCooldowns.actors[guid][7].charge_count, 1)
        update(0)
        await db.flushDeferred()
        assert.equal(before[7].charge_count, 2)
        assert.equal(db.read(1, read)[7].charge_count, 0)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(read(again.load(1).state), { 7: { skill_id: 7, charge_count: 0 }, 8: skills[8] })
    } finally {
        again.close()
    }
})
test('v5 real entry and timer tick keep mailbox history paged for 5902', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const name = 'mail-tick'
    const first = achievementFixture(name, file)
    const proto = Object.getPrototypeOf(first.store.db.prepare('SELECT 1'))
    try {
        first.store.transact(first.session.id, 0, (s) => {
            s.mail = [{ guid, createtm: 1799999900, content: Buffer.alloc(1000, 100).toString('base64') }]
            delete s.mailboxV1
        })
        first.call('GetMailboxSummary')
        first.store.transact(first.session.id, 0, (s) => {
            const one = s.mailboxV1.history[0]
            s.mailboxV1.version = '120'
            s.mailboxV1.history = Array.from({ length: 120 }, (_, i) => ({
                ...one,
                base_version: String(i),
                mailbox_version: String(i + 1),
                summary: { ...one.summary, mailbox_version: String(i + 1) },
            }))
        })
    } finally {
        first.store.close()
    }
    const all = proto.all,
        counts = []
    t.mock.method(proto, 'all', function (...args) {
        const rows = all.apply(this, args)
        if (this.source.includes('SELECT source_key, payload FROM player_extensions')) counts.push(rows.length)
        return rows
    })
    const f = achievementFixture(name, file)
    try {
        f.store.setOnline(f.session.id, true, f.session.token)
        f.game.tick(f.session.id, f.session)
        f.call('GetMailboxSummary')
        assert.deepEqual(counts, [])
        const packet = f.call('SyncMailbox', { since_version: '110', max_deltas: 2 }).find((p) => p.id === 5902)
        const data = f.protocol.decode(f.protocol.byId.get(5902).rsp, packet.payload)
        assert.equal(data.last_version, '112')
        assert.deepEqual(
            data.deltas.map((row) => row.mailbox_version),
            ['111', '112'],
        )
        assert.deepEqual(counts, [2])
    } finally {
        f.store.close()
    }
})
test('v5 SQL mail window keeps unopened deltas across an unrelated save and isolates old views', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    state.mail = [{ guid, createtm: 1 }]
    const history = Array.from({ length: 120 }, (_, i) => ({
        base_version: String(i),
        mailbox_version: String(i + 1),
        changes: [{ mail_id: guid, mail: { content: 'x'.repeat(250) } }],
    }))
    state.mailboxV1 = {
        schema: 1,
        initialized: true,
        version: '120',
        history,
        views: {},
        claims: {},
        requests: {},
        all: {},
    }
    try {
        db.login('cold-mails', () => state)
    } finally {
        db.close()
    }
    const cold = new Store(file)
    try {
        const proto = Object.getPrototypeOf(cold.db.prepare('SELECT 1')),
            all = proto.all,
            counts = []
        t.mock.method(proto, 'all', function (...args) {
            const rows = all.apply(this, args)
            if (this.database === cold.db && this.source.includes('SELECT source_key, payload FROM player_extensions'))
                counts.push(rows.length)
            return rows
        })
        cold.login('cold-mails', seed, { identityOnly: true })
        cold.setOnline(1, true, 'mail-owner')
        assert.equal(cold.mailboxSource(1, false).mailboxV1.history.length, 0)
        cold.transact(
            1,
            0,
            (s) => {
                s.world.angle = 33
            },
            { managedRows: true },
        )
        const held = cold.mailboxSource(1, true).mailboxV1.history
        assert.deepEqual(counts, [])
        assert.deepEqual(deltaPage(held, '105', 2), history.slice(105, 107))
        assert.deepEqual(counts, [2])
        assert.deepEqual(deltaPage(held, '120', 5), [])
        assert.deepEqual(counts, [2])
        cold.db.exec('SAVEPOINT changed_revision')
        try {
            cold.db.exec('UPDATE players SET revision=revision+1 WHERE account_id=1')
            assert.throws(() => deltaPage(held, '10', 1), /Stale mailbox history/)
        } finally {
            cold.db.exec('ROLLBACK TO changed_revision; RELEASE changed_revision')
        }
        cold.transact(1, 0, (s) => {
            s.mailboxV1.history[0].changes[0].mail.content = 'next'
        })
        assert.deepEqual(counts, [2, 0, 120])
        assert.deepEqual(deltaPage(held, '0', 1), history.slice(0, 1))
        assert.equal(cold.load(1).state.mailboxV1.history[0].changes[0].mail.content, 'next')
    } finally {
        cold.close()
    }
})
test('v5 cold dense mail history opens only the requested deltas and preserves the prior revision', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    const state = seed()
    const history = Array.from({ length: 120 }, (_, i) => ({
        base_version: String(i),
        mailbox_version: String(i + 1),
        changes: [{ mail_id: guid, mail: { content: 'a'.repeat(256) } }],
    }))
    state.mailboxV1 = {
        schema: 1,
        initialized: true,
        version: '120',
        history,
        views: {},
        claims: {},
        requests: {},
        all: {},
    }
    try {
        db.login('dense-mail', () => state)
        const layout = new CombatLayout(db.db)
        const row = db.playerById.get(1)
        const index = layout.validateLogin(1, row)
        const group = index.groups.get('ext.mailboxV1.history')
        const opened = () => Array.from(group.rows.values()).filter((r) => r.decoded).length
        const copy = JSON.parse(row.state)
        layout.restore(1, row, copy, false, { managedRows: true })
        assert.equal(opened(), 0)
        const log = copy.mailboxV1.history
        assert(Object.isFrozen(log))
        assert.deepEqual(deltaPage(log, '102', 2), history.slice(102, 104))
        assert.equal(opened(), 2)
        assert.throws(() => {
            log[102].changes[0].mail.content = 'mutated'
        }, TypeError)
        const next = layout.pack(1, copy, row.revision, index)
        assert.equal(next.index.groups.get('ext.mailboxV1.history'), group)
        assert.equal(opened(), 2)
        db.transact(1, 0, (s) => {
            s.mailboxV1.history[0].changes[0].mail.content = 'replacement'
        })
        assert.deepEqual(deltaPage(log, '0', 1), history.slice(0, 1))
        assert.equal(opened(), 3)
        assert.equal(db.load(1).state.mailboxV1.history[0].changes[0].mail.content, 'replacement')
        db.transact(1, 0, (s) => {
            s.mailboxV1.history[1].mailbox_version = guid
        })
        const legacy = new CombatLayout(db.db)
            .validateLogin(1, db.playerById.get(1))
            .groups.get('ext.mailboxV1.history')
        assert.equal(legacy.pending, false)
        assert.equal(legacy.value[1].mailbox_version, guid)
    } finally {
        db.close()
    }
})
test('v5 mailbox projection preserves page bytes and sync history without opening other domains', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, game, protocol, call, state, session } = achievementFixture('mail-projection', file)
    let now = 1800000000
    game.clock = () => now
    const read = (name, request = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        return protocol.decode(e.rsp, call(name, request).find((p) => p.id === e.id).payload)
    }
    const summary = () => read('GetMailboxSummary').summary
    try {
        store.setOnline(session.id, true, session.token)
        store.transact(session.id, 0, (s) => {
            s.mail = [
                { guid, createtm: now, effecttm: 5, content: Buffer.from('a').toString('base64') },
                { guid: '3', createtm: now, visible_time: now + 2, content: Buffer.from('b').toString('base64') },
            ]
            delete s.mailboxV1
        })
        const before = summary()
        assert.equal(before.total_visible_count, 1)
        const rev = store.playerById.get(session.id).revision
        const source = store.mailboxSource(session.id, false)
        assert.equal(source.mailboxV1.history.length, 0)
        assert.equal(store.mailboxSource(session.id, true).mailboxV1.history.length, 1)
        const probe = t.mock.method(store, 'read')
        assert.deepEqual(summary(), before)
        assert.equal(read('ListMails', { list_type: 1, limit: 1 }).mails[0].mail_id, guid)
        assert.equal(read('SyncMailbox', { since_version: '0', max_deltas: 1 }).deltas.length, 1)
        assert.equal(store.playerById.get(session.id).revision, rev)
        assert.equal(probe.mock.callCount(), 0)
        now += 2
        assert.equal(summary().total_visible_count, 2)
        assert.equal(summary().total_visible_count, 2)
        const page = read('ListMails', { list_type: 1, limit: 1 })
        assert(page.has_more)
        const more = read('ListMails', { list_type: 1, limit: 1, cursor: page.cursor })
        assert.equal(more.mails[0].mail_id, '3')
        assert.equal(more.has_more, false)
        assert.deepEqual(more.summary, page.summary)
        assert.deepEqual(
            read('ListMails', { list_type: 2, limit: 2 }).mails.map((m) => m.mail_id),
            [guid, '3'],
        )
        assert.equal(read('ListMails', { list_type: 3, limit: 2 }).mails.length, 0)
        assert.deepEqual(read('ListMails', { list_type: 1, limit: 1 }), page)
        now += 3
        assert.equal(summary().total_visible_count, 1)
        assert.equal(read('ListMails', { list_type: 1, limit: 1, cursor: page.cursor }).mails.length, 0)
        assert.equal(read('ListMails', { list_type: 1, limit: 1 }).mails[0].mail_id, '3')
        assert.equal(state().mailboxV1.history.length, 3)
        const history = store.mailboxSource(session.id, true).mailboxV1.history
        assert.equal(store.mailboxSource(session.id, true).mailboxV1.history, history)
        assert(Object.isFrozen(history))
        const sync = (since_version) => read('SyncMailbox', { since_version, max_deltas: 1 })
        assert.equal(sync('1').last_version, '2')
        assert.equal(sync('1').has_more, true)
        assert.equal(sync('2').last_version, '3')
        assert.equal(sync('3').deltas.length, 0)
        assert.equal(summary().total_visible_count, 1)
        now -= 4
        assert.equal(sync('3').last_version, '4')
        assert.equal(history.length, 3)
        assert.equal(read('ListMails', { list_type: 1, limit: 1 }).mails[0].mail_id, guid)
        store.transact(session.id, 0, (s) => (s.mail[0].content = Buffer.from('new').toString('base64')), {
            defer: true,
        })
        assert.equal(store.mailboxSource(session.id, false), undefined)
        assert.equal(
            read('ListMails', { list_type: 1, limit: 1 }).mails[0].content,
            Buffer.from('new').toString('base64'),
        )
        store.transact(session.id, 0, (s) => {
            const root = s.mailboxV1
            root.version = guid
            root.history = [{ ...root.history.at(-1), mailbox_version: guid }]
        })
        assert.equal(sync('9007199254740993').last_version, guid)
        assert.equal(sync(guid).deltas.length, 0)
    } finally {
        store.close()
    }
})
test('v5 mail keeps uint64 row identity and array order through removal, replay and rollback', async (t) => {
    const file = fixture(t),
        out = file + '.v5',
        back = file + '.v4'
    const initial = seed()
    initial.mail = [
        { guid: '3', title: 'A' },
        { guid, content: 'B', read: false },
        { guid: '9007199254740993', content: 'C', reward: { rewards: [{ itemtype: 10, itemid: 2, itemnum: 1 }] } },
    ]
    const old = new Store(file, { layoutVersion: 4 })
    old.login('mail', () => initial)
    old.close()
    await migrateStorage(file, out)
    const db = new Store(out)
    try {
        const keys = () =>
            db.db
                .prepare("SELECT source_key FROM player_extensions WHERE namespace='ext.mail' ORDER BY ordinal")
                .pluck()
                .all()
        assert.deepEqual(
            keys(),
            initial.mail.map((x) => x.guid),
        )
        assert.equal(
            db.db
                .prepare("SELECT COUNT(*) FROM player_extensions WHERE namespace='ext.root' AND source_key='mail'")
                .pluck()
                .get(),
            0,
        )
        const previous = db.read(1, (s) => s.mail)
        assert(Object.isFrozen(previous[2].reward.rewards))
        db.db
            .exec(`CREATE TRIGGER no_rewrite BEFORE UPDATE ON player_extensions WHEN OLD.namespace='ext.mail' AND OLD.source_key!='${guid}' BEGIN SELECT RAISE(ABORT,'rewrote unrelated mail');END;
            CREATE TRIGGER cancel_mail AFTER DELETE ON player_extensions WHEN OLD.namespace='ext.mail' BEGIN SELECT RAISE(ABORT,'rollback mail'); END`)
        const change = (s) => {
            s.mail.shift()
            s.mail[0].read = true
        }
        assert.throws(() => db.transact(1, 0, change), /rollback mail/)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER cancel_mail')
        db.transact(1, 0, change, { defer: true })
        await db.flushDeferred()
        assert.deepEqual(previous, initial.mail)
        change(initial)
        assert.deepEqual(keys(), [guid, '9007199254740993'])
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER no_rewrite')
        const legacy = [{ guid, duplicate: true }, { legacy: true }]
        db.transact(1, 0, (s) => s.mail.push(...legacy))
        initial.mail.push(...legacy)
        assert.deepEqual(keys(), [guid, '9007199254740993', '@2', '@3'])
    } finally {
        await db.closeAsync()
    }
    await migrateStorage(out, back, { reverse: true })
    const copy = new Store(back)
    try {
        assert.deepEqual(copy.load(1).state, initial)
    } finally {
        copy.close()
    }
})
test('v5 keeps per-actor charge counts, empty actors, and ordered client history after reopen', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        state = seed()
    state.combat.heroCooldowns = {
        version: 1,
        actors: { [guid]: { 7: { skill_id: 7, charge_count: 1, cd: 100, begin_time: '7', cd_time_p: '8' } }, 2: {} },
    }
    state.anniversaryClientReports = { received: 2, recent: [{ event_id: 2 }, { event_id: 1 }], receipts: ['b', 'a'] }
    state.mailboxV1 = { views: { 1: { guid: '1' } }, requests: {}, history: [], claims: {}, all: {} }
    try {
        db.login('cooldown', () => state)
        db.transact(
            1,
            0,
            (s) => {
                s.combat.heroCooldowns.actors[guid][7].charge_count = 0
            },
            { defer: true },
        )
        await db.flushDeferred()
        state.combat.heroCooldowns.actors[guid][7].charge_count = 0
        assert.equal(
            db.db.prepare('SELECT charge_count FROM combat_states WHERE hero_guid=? AND config_id=7').get(guid)
                .charge_count,
            0,
        )
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 9705 pages committed history without opening unrelated collections and keeps pending and legacy rows visible', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, call, session, protocol, tables } = achievementFixture('history-v5', file)
    try {
        store.setOnline(session.id, true)
        const prepare = store.db.prepare.bind(store.db)
        let scans = 0
        store.db.prepare = (sql) => {
            const stmt = prepare(sql)
            if (sql.includes('FROM gacha_history WHERE') && !sql.includes('LIMIT')) {
                stmt.all = () => {
                    throw Error('unbounded history reload')
                }
                const iter = stmt.iterate.bind(stmt)
                stmt.iterate = (...args) => {
                    scans++
                    return iter(...args)
                }
            }
            return stmt
        }
        const [a] = tables.get('gacha').filter((r) => r.gachaType > 0)
        const type = a.gachaType
        const other = tables.get('gacha').find((r) => r.gachaType > 0 && r.gachaType !== type)
        assert(other)
        const page = (cursor = '0') => {
            const packets = call('GachaHistory', { gacha_type: type, cursor, select_num: 2 })
            assert.deepEqual(
                packets.map((p) => p.id),
                [9706, 9705],
            )
            return protocol.decode(protocol.byId.get(9706).rsp, packets[0].payload)
        }
        const ids = ['9', '10', '9007199254740993', '18446744073709551615']
        const row = (record_id) => ({
            record_id,
            gacha_type: type,
            pool_id: a.gachaId,
            gacha_time: '1800000000',
            item: [{ item_id: 1, item_type: 1, item_num: 1 }],
        })
        const update = (fn) =>
            store.transact(session.id, 0, (s) => {
                s.gacha ??= {}
                fn(s.gacha)
            })
        update((g) => {
            g.history = [...ids.map(row), { ...row('11'), gacha_type: other.gachaType, pool_id: other.gachaId }]
        })
        const read = store.read.bind(store)
        store.read = () => {
            throw Error('unrelated account load')
        }
        const first = page(),
            second = page(first.next_cursor)
        assert.equal(first.total_count, '4')
        assert.equal(first.has_more, true)
        assert.equal(second.has_more, false)
        assert.deepEqual(
            [...first.items, ...second.items].map((x) => x.record_id),
            ids.slice().reverse(),
        )
        store.read = read
        call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        store.flushPending()
        assert.deepEqual(page(), first)
        assert.equal(scans, 1)
        store.transact(session.id, 0, (s) => s.gacha.history.push(row('12')), { defer: true })
        assert.equal(page().total_count, '5')
        store.flushPending()
        assert.equal(page().total_count, '5')
        assert.equal(scans, 2)
        update((g) => {
            delete g.history[0].gacha_type
            delete g.history[2].gacha_type
            delete g.history[4].gacha_type
        })
        assert.equal(page().total_count, '5')
        const mixed = page(),
            middle = page(mixed.next_cursor),
            last = page(middle.next_cursor)
        assert.deepEqual(
            [...mixed.items, ...middle.items, ...last.items].map((x) => x.record_id),
            [ids[3], ids[2], '12', '10', '9'],
        )
        assert.equal(last.has_more, false)
        assert.equal(scans, 3)
        update((g) => {
            g.history[4].item = []
        })
        assert.throws(() => page(), /Invalid saved gacha history rewards/)
    } finally {
        store.close()
    }
})
test('v5 preserves typed receipt identities, timestamps, rewards and legacy shapes across a failed write and reopen', async (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    state.gacha = {
        draw_receipts: {
            draw: { pool: 9001, count: 10, time: 1793194357, reply: { gacha_results: [{ guid }] } },
            retired: { pool: 'old', count: 1, time: 'past', reply: null },
        },
    }
    state.hatchReceipts = { egg: { generation_version: 2, petGuid: guid } }
    state.hatchCardReceipts = { paid: { consumed_at: 1796403419, status: 'queued', egg_guid: guid } }
    state.petCaptureResults = { capture: { time: 0, pet_id: 12 } }
    state.storyKillReceipts = { old: { time: Number.MAX_SAFE_INTEGER, story_ids: [1] } }
    try {
        db.login('typed-receipts', () => state)
        const read = db.db.prepare('SELECT * FROM receipts WHERE source_key=?')
        const draw = read.get('draw')
        assert.equal(draw.fingerprint, '[9001,10]')
        assert.equal(draw.created_at_ms, 1793194357000)
        assert.deepEqual(JSON.parse(draw.result), state.gacha.draw_receipts.draw.reply)
        assert.equal(draw.payload, '{}')
        assert.equal(read.get('egg').generation, 2)
        assert.equal(read.get('paid').outcome, 'queued')
        assert.equal(read.get('capture').created_at_ms, 0)
        assert.equal(read.get('old').created_at_ms, null)
        assert.deepEqual(db.load(1).state, state)
        db.transact(
            1,
            0,
            (s) => {
                s.hatchCardReceipts.paid.status = 'claimed'
            },
            { defer: true },
        )
        db.db.exec(
            "CREATE TRIGGER reject_claim BEFORE UPDATE ON receipts WHEN NEW.outcome='claimed' BEGIN SELECT RAISE(ABORT,'claim rollback');END",
        )
        await assert.rejects(db.flushDeferred(), /claim rollback/)
        assert.equal(read.get('paid').outcome, 'queued')
        db.db.exec('DROP TRIGGER reject_claim')
        await db.flushDeferred()
        assert.equal(read.get('paid').outcome, 'claimed')
        state.hatchCardReceipts.paid.status = 'claimed'
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 joined formations and pity stay isolated across deferred flush, edits and rollback', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    initial.player.group_mgrs = [
        { type: 1, cur_group: 1, groups: [{ id: 1, control: guid, heros: [{ hero_id: guid }] }] },
    ]
    const pool = (id) => ({
        gacha_type: 1,
        guarantee_groups: [{ pity_id: id, inherit: 1, group: 2, type: 1 }],
        pity: [{ pity_id: id, pity_count: 9, is_completed: false }],
    })
    initial.gacha = { pools: { 1: pool(1), 2: pool(2) } }
    const read = (id = 1) => db.read(id, (s) => [s.player.group_mgrs, s.gacha.pools])
    try {
        db.login('joined-a', () => initial)
        db.login('joined-b', () => ({ ...initial, player: { ...initial.player, basic_info: { id: 2 } } }))
        const [groups, pools] = read()
        assert.throws(() => (groups[0].groups[0].heros[0].hero_id = '2'), TypeError)
        assert.throws(() => pools[1].pity[0].pity_count++, TypeError)
        assert.notEqual(read(2)[0], groups)
        assert.notEqual(read(2)[1], pools)
        db.transact(1, 10705, (s) => s.world.pos.x++, {
            defer: true,
            fork: (b) => ({ ...b, world: structuredClone(b.world) }),
        })
        await db.flushDeferred()
        assert.equal(read()[0], groups)
        assert.equal(read()[1], pools)
        const edit = (s) => {
            s.player.group_mgrs[0].groups[0].control = '9'
            s.gacha.pools[1].pity[0].pity_count++
        }
        db.db.exec(
            "CREATE TRIGGER refuse_formation BEFORE UPDATE ON formations BEGIN SELECT RAISE(ABORT,'refuse formation'); END",
        )
        assert.throws(() => db.transact(1, 1, edit), /refuse formation/)
        assert.equal(read()[0], groups)
        assert.equal(read()[1], pools)
        db.db.exec('DROP TRIGGER refuse_formation')
        db.transact(1, 1, edit)
        const [next, changed] = read()
        assert.equal(next[0].groups[0].control, '9')
        assert.equal(changed[1].pity[0].pity_count, 10)
        assert.equal(changed[2].pity[0].pity_count, 9)
        assert.equal(groups[0].groups[0].control, guid)
        assert.equal(pools[1].pity[0].pity_count, 9)
        assert.deepEqual(read(2), [groups, pools])
    } finally {
        db.close()
    }
})
test('v5 shares only equal inheritable pity and preserves distinct retired pool counts on reopen', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const pool = (id, inherit = 1, gacha_type = 1) => ({
        gacha_type,
        gacha_pool: { pool_id: id },
        guarantee_groups: [{ pity_id: id, inherit, group: 2, type: 1 }],
        pity: [{ pity_id: id, pity_count: 9, is_completed: false }],
    })
    const state = {
        gacha: {
            pools: { 1: pool(1), 2: pool(2), 3: pool(3, 0), 4: pool(4, 1, 2) },
            draw_receipts: { old: { reply: { ok: true } } },
        },
    }
    const shared = () => db.db.prepare("SELECT pity_count FROM gacha WHERE source_key LIKE '@pity:%'").pluck().all()
    try {
        db.login('pity', () => state)
        assert.deepEqual(db.load(1).state, state)
        assert.deepEqual(shared(), [9])
        assert.equal(db.db.prepare("SELECT count(*) FROM receipts WHERE domain='gacha.draw'").pluck().get(), 1)
        db.transact(1, 0, (s) => {
            s.gacha.pools[2].pity[0].pity_count = 10
        })
        assert.deepEqual(shared(), [])
        state.gacha.pools[2].pity[0].pity_count = 10
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 managed refresh borrows published rows, rolls back edits and invalidates on changes', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    const key = '100:42'
    const refresh = (fn) => db.transact(1, 9193, fn, { managedRows: true, skipUnchanged: true })
    try {
        db.login('refresh', () => ({ ...seed(), worldObjects: { [key]: { obj_id: 42, active: true } } }))
        const base = db.read(1, (s) => [s.worldObjects, s.pets])
        const token = db.readCacheToken(1)
        refresh((s) => {
            assert.equal(worldView(s), base[0])
            assert.equal(petView(s), base[1])
        })
        assert.equal(db.readCacheToken(1), token)
        const edit = (s) => {
            editWorld(s, key).active = false
            editPet(s, base[1][0].guid).name = 'after'
        }
        assert.throws(
            () =>
                refresh((s) => {
                    edit(s)
                    throw Error('failed reply')
                }),
            /failed reply/,
        )
        assert.equal(db.readCacheToken(1), token)
        refresh(edit)
        assert.notEqual(db.readCacheToken(1), token)
        assert.equal(base[0][key].active, true)
        assert.equal(base[1][0].name, 'test')
        const saved = db.load(1).state
        assert.equal(saved.worldObjects[key].active, false)
        assert.equal(saved.pets[0].name, 'after')
    } finally {
        db.close()
    }
})
test('v5 opt-in queries skip unrelated domains, preserve pending logs and isolate retained references', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    const state = seed()
    state.sample = { v: 0 }
    try {
        db.login('query', () => state)
        const revision = () => db.playerById.get(1).revision
        const token = db.readCacheToken(1)
        let retained
        const stringify = JSON.stringify
        try {
            JSON.stringify = function (value, ...args) {
                assert(
                    !value?.player?.basic_info && value?.[0]?.data?.length !== 70000,
                    'unexpected whole player or pet encode',
                )
                return stringify(value, ...args)
            }
            db.transact(
                1,
                5900,
                (s) => {
                    retained = s
                    assert.equal(s.sample.v, 0)
                    assert(Object.getOwnPropertyDescriptor(s, 'pets').get)
                    s.temporary = undefined
                },
                { skipUnchanged: true },
            )
        } finally {
            JSON.stringify = stringify
        }
        assert.equal(revision(), 0)
        assert.equal(db.readCacheToken(1), token)
        retained.pets[0].name = 'detached'
        assert.equal(db.load(1).state.pets[0].name, 'test')
        db.transact(
            1,
            10705,
            (s) => {
                s.sample.v = 3
            },
            { defer: true, logDeferred: true },
        )
        const pending = db.pending.get(1)
        db.transact(
            1,
            5900,
            (s) => {
                assert.equal(s.sample.v, 3)
            },
            { skipUnchanged: true },
        )
        assert.equal(db.pending.get(1), pending)
        assert.throws(
            () =>
                db.transact(
                    1,
                    5900,
                    (s) => {
                        s.pets[0].name = 'bad'
                        throw Error('reject')
                    },
                    { skipUnchanged: true },
                ),
            /reject/,
        )
        db.transact(
            1,
            5900,
            (s) => {
                delete s.sample
                s.world.pos.x = 0
                s.pets[0].name = 'new'
            },
            { skipUnchanged: true },
        )
        assert.equal(revision(), 1)
        assert.deepEqual(db.db.prepare('select message_id from request_log order by id').pluck().all(), [10705, 5900])
        const saved = db.load(1).state
        assert.equal(saved.world.pos.x, 0)
        assert(!Object.hasOwn(saved, 'sample'))
        assert.equal(saved.pets[0].name, 'new')
    } finally {
        db.close()
    }
})
// Count actual executions, including statements prepared before the probe.
function observePetQueries(t, db, visit) {
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1'))
    const all = proto.all
    t.mock.method(proto, 'all', function (...args) {
        if (this.database === db && this.source.includes('FROM pets WHERE')) visit()
        return all.apply(this, args)
    })
}
test('v5 cache protects live and dirty baselines, evicts the least recently read offline account and caps admission', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    try {
        for (let id = 1; id <= 10; id++)
            db.login('cache-' + id, () => {
                const s = seed()
                s.player.basic_info.id = id
                return s
            })
        let visits = 0
        observePetQueries(t, db.db, () => visits++)
        const read = (id) => db.read(id, (s) => s.pets[0].name)
        db.setOnline(1, true)
        read(1)
        read(2)
        db.transact(
            2,
            0,
            (s) => {
                s.pets[0].name = 'pending'
            },
            { defer: true },
        )
        for (let id = 3; id <= 8; id++) read(id)
        assert.equal(visits, 8)
        read(3)
        read(9)
        read(10)
        assert.equal(visits, 10)
        read(1)
        read(3)
        assert.equal(read(2), 'pending')
        db.flushPending()
        assert.equal(read(2), 'pending')
        assert.equal(visits, 10)
        read(4)
        assert.equal(visits, 11)
        for (let id = 2; id <= 10; id++) if (id !== 5) db.transact(id, 0, () => {}, { defer: true })
        read(5)
        read(5)
        assert.equal(visits, 13)
        db.flushPending()
        read(5)
        read(5)
        assert.equal(visits, 14)
        db.setOnline(1, false)
        read(1)
        assert.equal(visits, 15)
    } finally {
        db.close()
    }
})
test('v5 online accounts keep independent 10705 baselines across overlapping saves and reconnect', async (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { game, protocol, store, session, tables } = achievementFixture('parallel-1', file)
    try {
        const sessions = [session]
        let seq = 100
        function send(s, name, data) {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(s, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, data) })
        }
        for (let id = 2; id <= 12; id++) {
            const s = {}
            send(s, 'EnterGame', { open_id: 'parallel-' + id })
            assert.equal(s.id, id)
            sessions.push(s)
        }
        const pulse = (s) => send(s, 'BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        const actors = new Map()
        let target, maxHp
        for (const s of sessions) {
            store.setOnline(s.id, true, s.token)
            store.transact(s.id, 0, (state) => {
                state.probe = s.id
                qualifyCurrentCombatWorld(tables, state)
                fundCurrentCombatActors(tables, state, { heroes: [199001] })
                actors.set(s.id, state.player.heros_info.heros.find((h) => h.conf_id === 199001).guid)
                const group = currentFixedGroup(tables, state, { minHp: 50 })
                target ??= group.ids[0]
                maxHp ??= group.definitions[0].max_hp
                assert.equal(group.ids[0], target)
                assert.equal(group.definitions[0].max_hp, maxHp)
            })
            pulse(s)
        }
        const get = store.playerById.get.bind(store.playerById)
        let headers = 0,
            collections = 0
        store.playerById.get = (id) => {
            headers++
            return get(id)
        }
        observePetQueries(t, store.db, () => collections++)
        const first = store.flushDeferred()
        pulse(sessions[11])
        await first
        assert(store.pending.has(12))
        await store.flushDeferred()
        // Same monster, effect and damage IDs in all accounts. Only the loss differs.
        for (const s of sessions) {
            send(s, 'BattleInfoReduce', {
                base_time: '1800000000000',
                uint64_dic: [actors.get(s.id), target, '1001', '199001011', '19900101'],
                battle_info: [
                    {
                        element_info: {
                            op: 1,
                            tar_id: '2',
                            uniqueId: '3',
                            buff: {
                                cfg_id: 4,
                                attacker_id: '1',
                                executor_id: '2',
                                source_id: '1',
                                creator_id: '1',
                                source_behavior_id: '9837213637',
                                from_type: 1,
                                from_params: 19900101,
                                begin_time: '0',
                                layer: 1,
                            },
                            verify_info: { source_type: 1, source_id: '1', op_time: '0', battle_index: '3001' },
                        },
                    },
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            element_uniqueId: '3',
                            skill_id: 5,
                            hp_change: -s.id,
                            dmg_inc_id: 1,
                        },
                    },
                ],
            })
            assert.equal(store.pending.get(s.id).state.probe, s.id)
            assert.equal(store.pending.get(s.id).state.combat.entities[target].hp, maxHp - s.id)
        }
        assert.deepEqual([headers, collections], [0, 0])
        await store.flushDeferred()
        assert.equal(
            store.db
                .prepare(
                    "SELECT count(*) FROM receipts WHERE domain IN ('hurt_receipts','recentBlock','hitSpRecovery')",
                )
                .pluck()
                .get(),
            0,
        )
        assert.equal(
            store.read(1, (s) => s.combat.hurt_receipts.receipt.order.length),
            1,
        )
        assert.throws(
            () =>
                store.withCommitHook(
                    11,
                    () => {
                        throw Error('cancel audit')
                    },
                    () =>
                        store.transact(11, 0, (s) => {
                            s.probe = -1
                        }),
                ),
            /cancel audit/,
        )
        assert.equal(
            store.read(11, (s) => s.probe),
            11,
        )
        store.transact(
            11,
            0,
            (s) => {
                s.probe = 111
            },
            { defer: true },
        )
        const saving = store.flushDeferred()
        store.setOnline(11, false)
        await saving
        store.setOnline(11, true, 'replacement-11')
        assert.equal(
            store.read(11, (s) => s.combat.hurt_receipts),
            undefined,
        )
        assert.equal(
            store.read(11, (s) => s.probe),
            111,
        )
        store.transact(11, 0, (s) => {
            s.probe = 11
        })
        headers = collections = 0
        store.setOnline(12, false)
        store.setOnline(12, true)
        pulse(sessions[11])
        assert.equal(store.pending.get(12).state.probe, 12)
        assert.deepEqual([headers, collections], [1, 1])
        store.flushPending()
        for (const s of sessions) {
            const saved = store.load(s.id).state
            assert.equal(saved.probe, s.id)
            assert.equal(saved.combat.entities[target].hp, maxHp - s.id)
        }
    } finally {
        store.close()
    }
})
test('v5 identity login validates once per revision and shares no mutable player across login and entry', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    const resolve = () => db.login('entry', seed, { identityOnly: true })
    let visits = 0
    observePetQueries(t, db.db, () => visits++)
    try {
        assert.deepEqual(resolve(), { id: 1 })
        assert.equal(visits, 1)
        db.setOnline(1, true, 'entry')
        assert.deepEqual(resolve(), { id: 1 })
        const privateCopy = db.login('entry', seed)
        privateCopy.state.pets[0].name = 'outside'
        db.transact(1, 5001, (s) => {
            assert.equal(s.pets[0].name, 'test')
            s.world.pos.y = 7
        })
        assert.equal(visits, 1)
        db.db
            .prepare("UPDATE players SET revision=revision+1,state=json_set(state,'$.__v5Rows',-1) WHERE account_id=1")
            .run()
        assert.throws(resolve, /Incomplete v5 player rows/)
        assert.throws(resolve, /Incomplete v5 player rows/)
        assert.equal(visits, 3)
    } finally {
        db.close()
    }
})
test('v5 private copies isolate nested SQL data, reserved keys and the published player between edits', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    try {
        const initial = seed()
        initial.pets[0].gene_infos = [{ level: 1, parts: [0, false, null] }]
        initial.petCatchPreviews = JSON.parse(
            '{"__proto__":{"nested":[2]},"constructor":{"nested":[3]},"8":{"nested":[4]}}',
        )
        initial.worldObjects = { '100:1': { pos: { x: 3, y: 0 }, claims: [{ step: 1 }] } }
        db.login('copies', () => initial, { identityOnly: true })
        const a = db.load(1).state,
            b = db.load(1).state
        assert.deepEqual(a, initial)
        assert.equal(Object.getPrototypeOf(a.petCatchPreviews), Object.prototype)
        assert(Object.hasOwn(a.petCatchPreviews, '__proto__'))
        a.petCatchPreviews.__proto__.nested.push(10)
        a.pets[0].gene_infos[0].parts[0] = 2
        a.worldObjects['100:1'].claims[0].step = 2
        assert.deepEqual(b, initial)
        assert.throws(
            () =>
                db.transact(1, 0, (s) => {
                    s.pets[0].gene_infos[0].parts.splice(0)
                    s.petCatchPreviews['8'].nested[0] = 10
                    throw Error('reject copies')
                }),
            /reject copies/,
        )
        assert.deepEqual(db.load(1).state, initial)
    } finally {
        db.close()
    }
})
test('v5 solo login and full reconnect do not load a detached player again after commit', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, game, protocol } = achievementFixture('v5-solo-entry', file)
    try {
        const read = t.mock.method(store, 'load')
        const session = {}
        const send = (name, seq, data) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq, payload: protocol.encode(entry.req, data) })
        }
        const req = { open_id: 'v5-solo-entry' }
        send('Login', 1, req)
        store.setOnline(session.id, true, session.token)
        const replies = send('EnterGame', 2, { ...req, reconnect: true })
        assert.equal(replies.at(-1).id, 5001)
        assert(replies.some((p) => p.id === 9853))
        assert.equal(read.mock.callCount(), 0)
    } finally {
        store.close()
    }
})
test('v5 story writer propagates only the appended ID and replaced watch across pending combat and rollback', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const { store, game, session, call, tables, protocol } = achievementFixture('v5-stories', file)
    try {
        const id = tables.get('story').find((r) => r.id && !(r.mapId || r.mapId_id))?.id
        assert(id)
        store.transact(session.id, 1, (s) => {
            s.storyIds = [12, 13]
            s.storyWatches = { '12:0:0': { story_id: 12, tag: 0 } }
        })
        const entry = protocol.byName.get('CSProtoSetStoryId')
        const handler = game.handlers.get(entry.id)
        const key = id + ':0:0'
        let insert = true
        game.handlers.set(entry.id, (c, r) => {
            const ids = c.state.storyIds,
                watches = c.state.storyWatches
            assert(Object.isFrozen(ids) && Object.isFrozen(watches))
            const res = handler(c, r)
            assert.deepEqual([...changedRows(watches, c.state.storyWatches)], [key])
            assert.equal(watches['12:0:0'], c.state.storyWatches['12:0:0'])
            if (insert) assert.deepEqual([...changedRows(ids, c.state.storyIds)], ['2'])
            else assert.equal(ids, c.state.storyIds)
            return res
        })
        const watch = (param) => call('SetStoryId', { story_id: id, story_type: 0, tag: 0, param })
        call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        const prior = store.pending.get(session.id)
        assert(prior)
        store.db.exec(
            "CREATE TRIGGER cancel_watch BEFORE INSERT ON stories WHEN NEW.kind='storyWatches' BEGIN SELECT RAISE(ABORT,'watch rollback');END",
        )
        assert.throws(() => watch(1), /watch rollback/)
        assert.equal(store.pending.get(session.id), prior)
        assert.deepEqual(prior.state.storyIds, [12, 13])
        store.db.exec('DROP TRIGGER cancel_watch')
        watch(2)
        insert = false
        watch(3)
        const saved = store.load(session.id).state
        assert.deepEqual(saved.storyIds, [12, 13, id])
        assert.equal(saved.storyWatches[key].click_count, 3)
    } finally {
        store.close()
    }
})
test('v5 identity login validates history without fetching reward bodies until a full view is needed', (t) => {
    const file = fixture(t),
        seedDb = new Store(file, { layoutVersion: 5 })
    const initial = seed()
    initial.gacha = {
        history: Array.from({ length: 120 }, (_, i) => ({
            record_id: String(i + 1),
            pool_id: 2,
            gacha_type: 1,
            gacha_time: '1830000000',
            item: [{ item_type: 1, item_id: 2, item_num: 1 }],
        })),
    }
    try {
        seedDb.login('history-id', () => initial)
    } finally {
        seedDb.close()
    }
    const store = new Store(file)
    try {
        const proto = Object.getPrototypeOf(store.db.prepare('SELECT 1')),
            all = proto.all
        let fetched = 0,
            changeRevision = true
        t.mock.method(proto, 'all', function (...args) {
            if (
                changeRevision &&
                this.database === store.db &&
                this.source.includes('FROM gacha_history WHERE') &&
                this.source.includes('SELECT revision FROM players')
            ) {
                changeRevision = false
                store.db.exec('UPDATE players SET revision=revision+1 WHERE account_id=1')
            }
            const rows = all.apply(this, args)
            if (this.database === store.db && this.source.includes('FROM gacha_history WHERE')) fetched += rows.length
            return rows
        })
        const login = () => store.login('history-id', seed, { identityOnly: true })
        assert.deepEqual(login(), { id: 1 })
        store.setOnline(1, true, 'history')
        assert.deepEqual(login(), { id: 1 })
        assert.equal(fetched, 0)
        assert.throws(() => store.load(1), /Invalid collection gacha.history/)
        assert.deepEqual(login(), { id: 1 })
        assert.deepEqual(store.load(1).state.gacha, initial.gacha)
        assert.equal(fetched, 120)
        store.transact(1, 0, (s) => {
            s.world.angle = 54
        })
        assert.deepEqual(store.load(1).state.gacha, initial.gacha)
        assert.equal(fetched, 120)
        store.db.exec(
            "UPDATE players SET revision=revision+1;UPDATE gacha_history SET extra='{\"pool_id\":3}' WHERE record_id='120'",
        )
        assert.throws(login, /Duplicate stored field pool_id/)
        store.db.exec("DELETE FROM gacha_history WHERE record_id='120'")
        assert.throws(login, /Invalid collection gacha.history/)
    } finally {
        store.close()
    }
})
test('v5 identity-only login rejects conflicting legacy fields inside a deferred pet row', (t) => {
    const db = new Store(fixture(t), { layoutVersion: 5 })
    try {
        db.login('invalid-pet', seed)
        db.db.exec("UPDATE pets SET config_id=1,extra=json_set(extra,'$.config_id',2) WHERE kind='pets'")
        assert.throws(() => db.login('invalid-pet', seed, { identityOnly: true }), /Duplicate stored field config_id/)
        db.db.exec("UPDATE pets SET extra=json_remove(extra,'$.config_id') WHERE kind='pets'")
        assert.deepEqual(db.login('invalid-pet', seed, { identityOnly: true }), { id: 1 })
    } finally {
        db.close()
    }
})
test('a cold v5 query publishes its index only after the transaction succeeds', (t) => {
    const file = fixture(t)
    const first = new Store(file, { layoutVersion: 5 })
    first.login('cold', seed)
    first.close()
    const db = new Store(file)
    const noop = () => db.transact(1, 5900, (s) => s.world.map_id, { skipUnchanged: true })
    try {
        const prepare = db.db.prepare.bind(db.db)
        let visits = 0,
            prepared = 0
        observePetQueries(t, db.db, () => visits++)
        db.db.prepare = (sql) => {
            if (sql.includes('SELECT * FROM pets WHERE')) prepared++
            return prepare(sql)
        }
        assert.throws(
            () =>
                db.transact(
                    1,
                    5900,
                    () => {
                        throw Error('cancel')
                    },
                    { skipUnchanged: true },
                ),
            /cancel/,
        )
        assert.equal(visits, 1)
        assert.equal(noop(), 100)
        assert.equal(visits, 2)
        assert.equal(prepared, 1)
        let retained
        db.transact(
            1,
            5900,
            (s) => {
                retained = s
            },
            { skipUnchanged: true },
        )
        db.read(1, (s) => assert.equal(typeof Object.getOwnPropertyDescriptor(s, 'pets').get, 'function'))
        assert.equal(noop(), 100)
        assert.equal(visits, 2)
        assert.equal(db.playerById.get(1).revision, 0)
        db.transact(1, 1, (s) => {
            s.pets[0].name = 'updated'
        })
        assert.equal(retained.pets[0].name, 'test')
        assert.equal(db.load(1).state.pets[0].name, 'updated')
    } finally {
        db.close()
    }
})
test('v5 narrow ID collections preserve ordinals, deferred views and old mixed types on both sides of the range', (t) => {
    const file = fixture(t),
        s = seed()
    s.world.points = [11, 3, 11, '4', null, 0, 7, 8, 3, 2, 1, 16, 17]
    s.storyIds = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 21, '19']
    s.storyWatches = { a: { time: 90 } }
    s.worldHistory = [{ map_id: 100, point_id: 3 }]
    s.exploration = { mission_info: [{ exploration_id: 45, num: 2 }] }
    const first = new Store(file, { layoutVersion: 5 })
    first.login('ordered', () => s)
    first.close()
    const db = new Store(file)
    try {
        const borrowed = db.read(1, (x) => x)
        assert.equal(typeof Object.getOwnPropertyDescriptor(borrowed.world, 'points').get, 'function')
        db.transact(1, 0, (x) => {
            x.world.points.splice(1, 2)
            x.storyIds.push(41)
        })
        assert.deepEqual(borrowed.world.points, s.world.points)
        assert.deepEqual(borrowed.storyIds, s.storyIds)
        s.world.points.splice(1, 2)
        s.storyIds.push(41)
        assert.deepEqual(db.load(1).state, s)
    } finally {
        db.close()
    }
})
test('v5 cultivation stores events and assistants independently of historical endings and archive slots', async (t) => {
    const file = fixture(t),
        legacy = new Store(file, { layoutVersion: 4 }),
        target = file + '.new',
        back = file + '.back'
    const initial = seed()
    initial.activities = {
        60001: {
            opened: 123,
            other: { kept: true },
            growup: {
                action_count: 0,
                event_datas: [{ event_id: 1 }, { event_id: 1, finish: true }],
                assist_chars: [
                    { assist_char_id: 3, bond: 5 },
                    { assist_char_id: 4, bond: 8 },
                ],
                end_data: { complete_end: [{ id: 7, top_rating: '9223372036854775807' }], marker: 1 },
                final_wins: [],
            },
            growupRuntime: { eventReplies: { 'b:1': { id: 2 }, 'a:2': { id: 3 } } },
            growupPermanent: { levels: { 3: 2 }, endings: { [guid]: { id: 7 } }, upgrades: {} },
            growupArchive: { archive: [{ archive_id: 2, guid }], trails: [] },
        },
        60002: { growup: { event_datas: null, legacy: [] } },
    }
    legacy.login('activity', () => initial)
    legacy.close()
    await migrateStorage(file, target)
    const db = new Store(target)
    const edit = (s) => {
        const row = s.activities[60001]
        row.growup.action_count++
        row.growup.assist_chars[1].bond++
        row.growup.event_datas.push({ event_id: 9 })
        row.growupRuntime.eventReplies['c:4'] = { id: 5 }
    }
    try {
        const old = db.read(1, (s) => s.activities)
        assert.deepEqual(old, initial.activities)
        assert(Object.isFrozen(old[60001].growup.event_datas))
        db.db.exec(`CREATE TEMP TABLE written(k TEXT);
            CREATE TEMP TRIGGER changed AFTER UPDATE ON activities BEGIN INSERT INTO written VALUES(NEW.source_key);END;
            CREATE TEMP TRIGGER added AFTER INSERT ON activities BEGIN INSERT INTO written VALUES(NEW.source_key);END;
            CREATE TEMP TRIGGER removed AFTER DELETE ON activities BEGIN INSERT INTO written VALUES(OLD.source_key);END;
            CREATE TEMP TRIGGER fail_event AFTER INSERT ON activities WHEN NEW.source_key LIKE '%eventReplies%' BEGIN SELECT RAISE(ABORT,'event rollback');END`)
        assert.throws(() => db.transact(1, 10411, edit), /event rollback/)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER fail_event')
        db.transact(1, 10411, edit)
        const keys = db.db.prepare('SELECT k FROM written ORDER BY k').pluck().all()
        assert.deepEqual(keys, [
            '@cult:60001:growup',
            '@cult:60001:growup.assist_chars:1',
            '@cult:60001:growup.event_datas:2',
            '@cult:60001:growupRuntime.eventReplies:c:4',
        ])
        assert.deepEqual(old, initial.activities)
        edit(initial)
        assert.deepEqual(db.load(1).state, initial)
        db.transact(1, 10411, (s) => {
            delete s.activities[60001].growupRuntime.eventReplies['b:1']
        })
        delete initial.activities[60001].growupRuntime.eventReplies['b:1']
    } finally {
        db.close()
    }
    await migrateStorage(target, back, { reverse: true })
    const result = new Store(back)
    try {
        assert.deepEqual(result.load(1).state, initial)
    } finally {
        result.close()
    }
})
test('v5 daily rollover and battle pass counters never rewrite weekly claims or other seasons', async (t) => {
    const file = fixture(t),
        source = new Store(file, { layoutVersion: 4 }),
        target = file + '.v5',
        back = file + '.v4'
    const day = { key: 10, counts: { 'spent:10:3': 5 }, claimed: [] },
        week = { key: 2, counts: { 1: 2 }, claimed: [8] }
    const initial = {
        dailyActive: { day, week, signature: 'unchanged' },
        battlePass: {
            activeKey: '1001:50',
            seasons: {
                '1001:50': {
                    level: 2,
                    free: [1],
                    tasks: { day, week, forever: { key: '1001:50', counts: { 9: 7 } } },
                    premiumOrders: { a: { time: 8 } },
                },
                '1001:25': { level: 5, tasks: { week } },
            },
        },
    }
    try {
        source.login('cycles', () => initial)
    } finally {
        source.close()
    }
    await migrateStorage(file, target)
    const db = new Store(target)
    const change = (s) => {
        s.dailyActive.day = { key: 11, counts: {}, claimed: [] }
        s.battlePass.seasons['1001:50'].tasks.day.counts['spent:10:3']++
    }
    try {
        const old = db.read(1, (s) => s.battlePass.seasons)
        db.db
            .exec(`CREATE TRIGGER unrelated_period BEFORE UPDATE ON activities WHEN OLD.source_key NOT IN ('1001:50:day','head:day') BEGIN SELECT RAISE(ABORT,'unrelated period');END;
        CREATE TRIGGER failed_period BEFORE UPDATE ON activities WHEN OLD.source_key='head:day' BEGIN SELECT RAISE(ABORT,'period rollback');END`)
        assert.throws(() => db.transact(1, 0, change), /period rollback/)
        assert.deepEqual(db.load(1).state, initial)
        db.db.exec('DROP TRIGGER failed_period')
        db.transact(1, 0, change, { defer: true })
        await db.flushDeferred()
        assert.deepEqual(old, initial.battlePass.seasons)
        change(initial)
        assert.deepEqual(db.load(1).state, initial)
        assert.equal(
            db.db
                .prepare(
                    "SELECT condition_values FROM activities WHERE kind='battlePass.seasons' AND source_key='1001:50:day'",
                )
                .pluck()
                .get(),
            '{"spent:10:3":6}',
        )
        db.db.exec('DROP TRIGGER unrelated_period')
    } finally {
        await db.closeAsync()
    }
    await migrateStorage(target, back, { reverse: true })
    const again = new Store(back)
    try {
        assert.deepEqual(again.load(1).state, initial)
    } finally {
        again.close()
    }
})
test('map, season and dungeon coordinates project distinct keys without changing the wire state', (t) => {
    const file = fixture(t)
    const state = seed()
    state.worldObjects = { '100:7': { obj_id: 7, complete: false }, '200:7': { obj_id: 7, complete: true } }
    state.achievements = { entries: { 310001: { value: 1 } } }
    state.activities = { 107: { opened: 99, claims: [3] } }
    state.battlePass = { seasons: { '1:50': { level: 3 }, '1:75': { level: 4 } } }
    state.entrust = {
        run: { instance_id: 2, dungeon_id: 120, star: 1, map_id: 333, start_time: 4, return_world: { map_id: 100 } },
        records: {},
    }
    const db = new Store(file, { layoutVersion: 5 })
    try {
        db.login('scope', () => state)
        assert.deepEqual(
            db.db.prepare('SELECT map_id FROM world_objects WHERE obj_id=7 ORDER BY map_id').pluck().all(),
            [100, 200],
        )
        assert.deepEqual(
            db.db
                .prepare('SELECT cycle_start_s FROM activities WHERE season_id=1 ORDER BY cycle_start_s')
                .pluck()
                .all(),
            [50, 75],
        )
        assert.equal(db.db.prepare("SELECT activity_id FROM activities WHERE kind='activities'").pluck().get(), 107)
        assert.equal(
            db.db.prepare("SELECT achievement_id FROM achievements WHERE kind='achievements.entries'").pluck().get(),
            310001,
        )
        db.transact(1, 0, (s) => s.entrust.run.instance_id++)
        state.entrust.run.instance_id++
        assert.equal(db.db.prepare("SELECT instance_id FROM dungeons WHERE kind='entrust'").pluck().get(), 3)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 stores reciprocal bindings once, keeps one-sided references, and swaps slots atomically', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    const pet = state.pets[0]
    pet.hero_id = guid
    state.player.heros_info.heros = [
        { guid, pet_id: pet.guid, wguid: 9, oguid: [3, 0, 5, 7, 0] },
        { guid: '42', pet_id: '999', wguid: 123, oguid: [] },
    ]
    state.player.soulessence_infos = { soulessences: [{ guid: 9, wear_hero: guid }] }
    state.ornaments = [
        { guid: 3, wear_hero: guid },
        { guid: 5, wear_hero: guid },
    ]
    try {
        db.login('links', () => state)
        assert.deepEqual(db.load(1).state, state)
        const raw = db.db.prepare('SELECT pet_id,wguid,oguid FROM heroes WHERE guid=?').get(guid)
        assert.equal(raw.pet_id, null)
        assert.equal(raw.wguid, null)
        assert.deepEqual(JSON.parse(raw.oguid), [0, 0, 0, 7, 0])
        assert.deepEqual(
            db.db.prepare("SELECT slot_no FROM equipments WHERE kind='ornaments' ORDER BY guid").pluck().all(),
            [1, 3],
        )
        const swap = (s) => {
            s.player.heros_info.heros[0].oguid = [5, 0, 3, 7, 0]
            s.pets[0].hero_id = '0'
        }
        db.db.exec("CREATE TRIGGER fail_slot BEFORE UPDATE ON equipments BEGIN SELECT RAISE(ABORT,'slot failed'); END")
        assert.throws(() => db.transact(1, 0, swap), /slot failed/)
        assert.deepEqual(db.load(1).state, state)
        db.db.exec('DROP TRIGGER fail_slot')
        db.transact(1, 0, swap)
        swap(state)
        assert.equal(db.db.prepare('SELECT pet_id FROM heroes WHERE guid=?').get(guid).pet_id, pet.guid)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 separates empty reward receipts across task epochs without reinterpreting legacy keys', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    state.taskFinishReceipts = { '104001:0': [], '104001:2': [{ itemid: 1, itemnum: 3 }], old: [] }
    state.taskAfterReceipts = { '104001:2:6:after': [] }
    state.taskEvents = { '104001:2:6:0': 1 }
    try {
        db.login('epoch', () => state)
        assert.deepEqual(
            db.db
                .prepare(
                    "SELECT epoch FROM receipts WHERE domain='taskFinishReceipts' AND scope_key='104001' ORDER BY epoch",
                )
                .pluck()
                .all(),
            [0, 2],
        )
        assert.equal(
            db.db
                .prepare("SELECT reward_lines FROM receipts WHERE domain='taskAfterReceipts' AND epoch=2")
                .pluck()
                .get(),
            '[]',
        )
        assert.equal(db.db.prepare("SELECT epoch FROM receipts WHERE source_key='old'").pluck().get(), null)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 rejects a changed primary key in an empty table before schema upgrades or migration', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    try {
        assert.equal(db.db.prepare('SELECT count(*) FROM home_buildings').pluck().get(), 0)
        db.db.exec('ALTER TABLE home_buildings RENAME COLUMN guid TO source_key')
        assert.throws(() => new CombatLayout(db.db), /primary key for home_buildings/)
    } finally {
        db.close()
    }
    assert.throws(() => new Store(file), /primary key for home_buildings/)
    await assert.rejects(migrateStorage(file, file + '.back', { reverse: true }), /primary key for home_buildings/)
    assert(!fs.existsSync(file + '.back'))
})
test('v5 home deadline index follows recorded crop and shipping clocks without offline settlement', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    state.home = {
        builds: [],
        perennialWaterSchedule: { version: 1, next_at: 80, entries: [{ at: 80 }] },
        dnaTreeSchedule: { version: 1, next_at: 60, entries: [{ at: 60, guid: 42 }] },
        dnaTrees: {
            version: 1,
            owner_id: 1,
            revision: 1,
            roots: { 42: { seed_id: 9, cycle: 1, ready: 65, water_at: 60, entropy: 0 } },
            counters: { 9: { gold: 0 } },
        },
    }
    state.homeExchange = {
        box: [{ id: 4, num: 1, unitPrice: 5, shippingAt: 40, settleAt: 100, day: 1, items: [{ guid }] }],
        shipments: [{ day: 0, settleAt: 50, items: [] }],
    }
    try {
        db.login('clock-index', () => state)
        assert.equal(
            db.db.prepare("SELECT guid FROM home_buildings WHERE kind='home.dnaTrees.roots'").pluck().get(),
            '42',
        )
        const due = (now) => db.dueHomes(now)[0]?.deadline
        assert.equal(due(39), undefined)
        assert.equal(due(40), 40)
        assert.equal(due(100), 40)
        assert.deepEqual(db.load(1).state, state)
        db.transact(
            1,
            0,
            (s) => {
                s.homeExchange.box = []
            },
            { defer: true },
        )
        assert.equal(due(100), undefined)
        await db.flushDeferred()
        assert.equal(due(100), 50)
        db.transact(1, 0, (s) => {
            s.homeExchange.shipments = []
        })
        assert.equal(due(100), 60)
        db.transact(1, 0, (s) => {
            s.home.dnaTreeSchedule = { version: 1, next_at: 0, entries: [] }
        })
        assert.equal(due(100), 80)
    } finally {
        await db.closeAsync()
    }
    const again = new Store(file)
    try {
        const current = again.load(1).state
        assert.deepEqual(current.home.dnaTrees, state.home.dnaTrees)
        assert.deepEqual(current.home.dnaTreeSchedule, { version: 1, next_at: 0, entries: [] })
        assert.deepEqual(again.dueHomes(100), [{ account_id: 1, deadline: 80 }])
    } finally {
        again.close()
    }
})
test('v5 home deadlines use only committed clocks, respect blocked jobs and survive retry', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = {
        home: {
            builds: [],
            productionJobs: {
                2: [{ kind: 'hatch', reportedPhase: 1, start: 70, seconds: 30, count: 1, reportedDone: 0 }],
            },
            productionWork: { nextAt: 100 },
            collectionProduction: {
                3: { pet: '0', clocks: [{ next: 5 }] },
                4: { blocked: true, pet: '1', clocks: [{ next: 4 }] },
            },
            ranches: { 5: { product_pets: [{ drop_times: [{ time: 150 }] }] } },
        },
        homeEmptyWorkProgress: { revision: 2, nextAt: 90 },
    }
    try {
        db.login('scheduler', () => state)
        assert.deepEqual(db.dueHomes(69), [])
        assert.deepEqual(db.dueHomes(70), [{ account_id: 1, deadline: 70 }])
        assert.throws(
            () =>
                db.transact(1, 0, (s) => {
                    delete s.home.productionJobs
                    throw Error('cancel clock')
                }),
            /cancel clock/,
        )
        assert.equal(db.dueHomes(80)[0].deadline, 70)
        db.transact(1, 0, (s) => (s.home.productionJobs['2'][0].reportedPhase = 2), { defer: true })
        assert.deepEqual(db.dueHomes(200), [])
        await db.flushDeferred()
        state.home.productionJobs['2'][0].reportedPhase = 2
        assert.deepEqual(db.dueHomes(200), [{ account_id: 1, deadline: 90 }])
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
        assert.equal(again.dueHomes(100)[0].deadline, 90)
    } finally {
        again.close()
    }
})
test('v5 starter columns retain source, unknown fields and absent legacy markers through rollback', (t) => {
    const file = fixture(t),
        store = new Store(file, { layoutVersion: 5 })
    const profile = { schemaVersion: 1, mode: 'normal', clientVersion: 'other-release', unknown: { key: 7 } }
    const query = store.db
        .prepare('SELECT starter_version,starter_mode,schema_source FROM players WHERE account_id=1')
        .raw()
    try {
        store.login('starter', seed)
        assert.deepEqual(query.get(), [null, null, null])
        assert(!Object.hasOwn(store.load(1).state, 'starterProfile'))
        store.transact(1, 0, (s) => {
            s.starterProfile = structuredClone(profile)
        })
        assert.deepEqual(query.get(), [1, 'normal', 'other-release'])
        assert.equal(
            store.db.prepare("SELECT count(*) FROM player_extensions WHERE source_key='starterProfile'").pluck().get(),
            0,
        )
        store.db.exec(
            "CREATE TEMP TRIGGER reject_profile AFTER UPDATE OF starter_mode ON players BEGIN SELECT RAISE(ABORT,'profile rollback'); END",
        )
        assert.throws(
            () =>
                store.transact(1, 0, (s) => {
                    s.starterProfile.mode = 'sandbox'
                }),
            /profile rollback/,
        )
        assert.deepEqual(query.get(), [1, 'normal', 'other-release'])
    } finally {
        store.close()
    }
    const reopened = new Store(file)
    try {
        assert.deepEqual(reopened.load(1).state.starterProfile, profile)
        reopened.transact(1, 0, (s) => {
            delete s.starterProfile
        })
        assert(!Object.hasOwn(reopened.load(1).state, 'starterProfile'))
        assert.deepEqual(
            reopened.db
                .prepare('SELECT starter_version,starter_mode,schema_source FROM players WHERE account_id=1')
                .raw()
                .get(),
            [null, null, null],
        )
    } finally {
        reopened.close()
    }
})
test('v5 wallet has one balance, preserves missing mirrors and projects committed public fields', () => {
    const store = new Store(':memory:', { layoutVersion: 5 })
    const state = seed()
    Object.assign(state.player.basic_info, {
        gold: 0,
        diamond: 40,
        name: 'demo',
        lv: 5,
        wardrobe: {},
        is_created: false,
    })
    state.player.attr_infos = {
        attrs: [
            { attr_id: 3, attr_val: '0' },
            { attr_id: 98, attr_val: '2' },
            { attr_id: 1, attr_val: '40' },
        ],
    }
    state.chatWorldRoom = 7
    state.nextItemGuid = 29
    state.nextCombatRuntimeEpoch = 717
    state.starterProfile = { clientVersion: 'source-release', mode: 'normal' }
    state.world.last_point_ack = { point: 23 }
    state.player.attr_infos.attrs.push({ attr_id: 200030, attr_val: '1797088431' })
    try {
        store.login('wallet', () => state)
        assert.deepEqual(store.load(1).state, state)
        assert.equal(store.maxWorldChatRoom(), 7)
        assert.deepEqual(store.publicProfiles(2), [{ id: 1, name: 'demo', lv: 5, wardrobe: {} }])
        assert.throws(
            () =>
                store.transact(1, 0, (s) => {
                    s.player.basic_info.diamond++
                }),
            /mirror mismatch/,
        )
        const row = store.db
            .prepare(
                'SELECT state,diamond,gold,stamina,other_attrs,stamina_at_s,schema_source,basic_extra,world_context,allocators FROM players',
            )
            .get()
        assert.equal(row.schema_source, 'source-release')
        assert.equal(row.stamina_at_s, 1797088431)
        assert.deepEqual(JSON.parse(row.allocators), { nextItemGuid: 29, nextCombatRuntimeEpoch: 717 })
        assert.deepEqual(JSON.parse(row.world_context), { last_point_ack: { point: 23 } })
        assert.equal(JSON.parse(row.basic_extra).id, 1)
        assert(
            !store.db
                .prepare("SELECT 1 FROM player_extensions WHERE source_key IN ('nextItemGuid','last_point_ack')")
                .get(),
        )
        assert.equal(row.gold, 0)
        assert.equal(row.diamond, 40)
        assert.equal(row.stamina, '0')
        assert.equal(JSON.parse(row.state).player.basic_info.diamond, undefined)
        assert.deepEqual(JSON.parse(row.other_attrs), [state.player.attr_infos.attrs[1]])
        assert.deepEqual(store.load(1).state, state)
    } finally {
        store.close()
    }
})
test('v5 persists settlement and progress once, with no partial rows after failed delivery', (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 })
    const state = seed()
    state.tasks = [{ task_id: 1, nodes: [{ node_id: 3 }] }]
    state.taskFinishReceipts = {}
    state.home = { builds: [{ guid: 5, build_id: 9, product: [{ id: 7 }] }], storedBuilds: [], level: 1 }
    state.achievements = { entries: { 13: { value: 0, claimed: false } } }
    state.weeklyDungeonRecords = {}
    state.journey = { targets: { 4: { value: 0 } } }
    state.activities = { 6: { opened: 300, claims: [] } }
    state.player.sbag_infos = { items: [{ guid: '9', itemid: 9000, itemnum: 0 }] }
    const settle = (s) => {
        if (s.taskFinishReceipts['1:2']) return
        s.tasks = []
        s.weeklyDungeonRecords['10'] = { success_count: 1 }
        s.achievements.entries['13'].value++
        s.home.builds[0].product = []
        s.journey.targets['4'].value++
        s.activities['6'].claims.push(1)
        s.player.sbag_infos.items[0].itemnum++
        s.taskFinishReceipts['1:2'] = [{ itemid: 9000, itemnum: 1 }]
    }
    try {
        db.login('settlement', () => state)
        db.db.exec(
            "CREATE TRIGGER reject_claim BEFORE INSERT ON receipts WHEN NEW.domain='taskFinishReceipts' BEGIN SELECT RAISE(ABORT,'claim failed'); END",
        )
        assert.throws(() => db.transact(1, 0, settle), /claim failed/)
        assert.deepEqual(db.load(1).state, state)
        db.db.exec('DROP TRIGGER reject_claim')
        db.transact(1, 0, settle)
        settle(state)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        again.transact(1, 0, settle)
        assert.deepEqual(again.load(1).state, state)
        assert.equal(
            again.db.prepare("SELECT count(*) AS n FROM receipts WHERE domain='taskFinishReceipts'").get().n,
            1,
        )
    } finally {
        again.close()
    }
})
test('migration preflight distinguishes temporary slots, aborts on orphans and never publishes partial saves', async (t) => {
    const file = fixture(t),
        store = new Store(file, { layoutVersion: 4 })
    const state = seed()
    state.player.group_mgrs = [{ type: 1, groups: [{ id: 0, heros: [{ hero_id: guid }] }] }]
    state.trialGroup = { heroes: [{ guid }] }
    store.login('first', () => state)
    store.login('second', (id) => ({ player: { basic_info: { id } } }))
    store.close()
    const check = preflight(file)
    assert.equal(check.players[0].temporarySlots, 1)
    const current = new Store(file)
    current.transact(1, 0, (s) => {
        delete s.trialGroup
    })
    current.close()
    await assert.rejects(migrateStorage(file, file + '.bad'), /Orphan formation/)
    assert(!fs.existsSync(file + '.bad'))
    const fixed = new Store(file)
    fixed.transact(1, 0, (s) => {
        s.trialGroup = state.trialGroup
    })
    fixed.db.exec(
        "CREATE TRIGGER reject_second BEFORE UPDATE ON players WHEN OLD.account_id=2 BEGIN SELECT RAISE(ABORT,'second failed'); END",
    )
    fixed.close()
    const bytes = fs.readFileSync(file)
    await assert.rejects(migrateStorage(file, file + '.bad'), /second failed/)
    assert.deepEqual(fs.readFileSync(file), bytes)
    assert(!fs.existsSync(file + '.bad'))
    const partial = fs.readdirSync(path.dirname(file)).find((x) => x.includes('.partial-'))
    assert.throws(() => new Store(path.join(path.dirname(file), partial)), /newer than this server/)
})
test('v5 tour signature preserves exact notification text, absence and empty lists', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        signature = '[{"start_time":0,"activity_id":8001,"end_time":1924963199}]'
    try {
        db.login('tour-signature', seed)
        const stored = db.db
            .prepare("SELECT tour_signature FROM activities WHERE kind='kiboTourPresentationSignature'")
            .pluck()
        assert.equal(stored.get(), undefined)
        db.transact(1, 0, (s) => {
            s.kiboTourPresentationSignature = '[]'
        })
        assert.equal(stored.get(), '[]')
        db.transact(
            1,
            0,
            (s) => {
                s.kiboTourPresentationSignature = signature
            },
            { defer: true },
        )
        assert.equal(stored.get(), '[]')
        await db.flushDeferred()
        assert.equal(stored.get(), signature)
        assert.equal(
            db.db.prepare("SELECT 1 FROM player_extensions WHERE source_key='kiboTourPresentationSignature'").get(),
            undefined,
        )
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        assert.equal(reopened.load(1).state.kiboTourPresentationSignature, signature)
        reopened.transact(1, 0, (s) => {
            delete s.kiboTourPresentationSignature
        })
        assert(!Object.hasOwn(reopened.load(1).state, 'kiboTourPresentationSignature'))
    } finally {
        reopened.close()
    }
})
test('v5 ranking reads period rows with exact scores and overlays current and pending owners before and after migration', async (t) => {
    const file = fixture(t),
        target = file + '.rank',
        back = file + '.back'
    const score = '9223372036854775807'
    const ledger = (best = score) => ({
        version: 1,
        periods: {
            sample: {
                period_key: 'sample',
                activity_id: 60001,
                start_time: 10,
                end_time: 20,
                best_score: best,
                last_score: '12',
                last_time: 18,
                last_instance: 5,
            },
            retired: { period_key: 'retired', best_score: '1234' },
        },
    })
    const old = new Store(file, { layoutVersion: 4 })
    try {
        old.login('a', () => ({ ...seed(), cultRankProgress: ledger() }))
        old.login('b', () => ({ cultRankProgress: ledger('90') }))
        old.login('c', () => ({}))
    } finally {
        old.close()
    }
    await migrateStorage(file, target)
    const db = new Store(target, { flushIntervalMs: 60000 })
    const read = () =>
        db.cultRankSnapshot((x) => x?.periods?.sample?.best_score, { id: 2, state: { cultRankProgress: ledger('91') } })
    try {
        assert.equal(
            db.db
                .prepare("SELECT count(*) FROM players WHERE json_type(state,'$.cultRankProgress') IS NOT NULL")
                .pluck()
                .get(),
            0,
        )
        assert.deepEqual(
            db.db
                .prepare(
                    "SELECT best_score,typeof(best_score),last_score FROM activities WHERE account_id=1 AND kind='cultRankProgress' AND source_key='p:sample'",
                )
                .raw()
                .get(),
            [score, 'text', '12'],
        )
        assert.deepEqual(
            read(),
            new Map([
                [1, score],
                [2, '91'],
            ]),
        )
        db.db.exec(
            "CREATE TRIGGER untouched_rank BEFORE UPDATE ON activities WHEN OLD.source_key='p:retired' BEGIN SELECT RAISE(ABORT,'retired rank changed'); END",
        )
        db.transact(1, 0, (s) => (s.cultRankProgress.periods.sample.best_score = '77'), { defer: true })
        assert.equal(read().get(1), '77')
        assert.equal(db.playerById.get(1).revision, 0)
        await db.flushDeferred()
        assert.equal(read().get(1), '77')
        db.db.exec(
            "CREATE TRIGGER block_rank BEFORE UPDATE ON activities WHEN OLD.source_key='p:sample' BEGIN SELECT RAISE(ABORT,'rank rollback'); END",
        )
        assert.throws(() => db.transact(1, 0, (s) => (s.cultRankProgress = ledger('99'))), /rank rollback/)
        assert.equal(read().get(1), '77')
        db.db.exec('DROP TRIGGER untouched_rank; DROP TRIGGER block_rank')
        db.transact(3, 0, (s) => (s.cultRankProgress = { version: 1, periods: {} }))
        assert.deepEqual(db.load(3).state.cultRankProgress, { version: 1, periods: {} })
    } finally {
        await db.closeAsync()
    }
    await migrateStorage(target, back, { reverse: true })
    const restored = new Store(back)
    try {
        assert.deepEqual(restored.load(1).state.cultRankProgress, ledger('77'))
        assert.deepEqual(restored.load(2).state.cultRankProgress, ledger('90'))
    } finally {
        restored.close()
    }
})
test('v5 preflight matches live shared rooms to account slots, leases and run generations', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 4 })
    const members = [
        { id: 1, site: 1, lease: 3 },
        { id: 2, site: 2, lease: 4 },
    ]
    const room = {
        schema_version: 1,
        id: '8',
        captain: 1,
        revision: 2,
        run_generation: 1,
        run_id: 'team-v2-run:1',
        members,
    }
    const run = {
        schema_version: 1,
        id: room.run_id,
        team_id: room.id,
        captain: 1,
        revision: 2,
        generation: 1,
        phase: 'playing',
        map_id: 100,
        members,
    }
    try {
        for (const { id, lease } of members)
            db.login('member-' + id, () => ({
                world: { map_id: 100 },
                entrust: { run: { instance_id: id, map_id: 100, status: 2 } },
                sharedTeamRun: { id: run.id, entry_instance_id: id, generation: 1, lease },
            }))
        db.db.exec(`CREATE TABLE team_v2_rooms(id INTEGER PRIMARY KEY,revision INTEGER,payload TEXT);
        CREATE TABLE team_v2_members(player_id INTEGER PRIMARY KEY,team_id INTEGER,site INTEGER);
        CREATE TABLE team_v2_runs(id TEXT PRIMARY KEY,team_id INTEGER,generation INTEGER,revision INTEGER,phase TEXT,payload TEXT);
        INSERT INTO team_v2_members VALUES(1,8,1),(2,8,2);
        INSERT INTO chat_messages(sender_id,chat_type,target_id,payload) VALUES(1,0,'2','{}')`)
        db.db.prepare('INSERT INTO team_v2_rooms VALUES(8,2,?)').run(JSON.stringify(room))
        db.db.prepare("INSERT INTO team_v2_runs VALUES(?,8,1,2,'playing',?)").run(run.id, JSON.stringify(run))
        assert.equal(preflight(file).players.length, 2)
        db.db.exec("UPDATE chat_messages SET target_id='9'")
        assert.throws(() => preflight(file), /direct chat recipient/)
        db.db.exec("UPDATE chat_messages SET target_id='2';UPDATE team_v2_members SET site=3 WHERE player_id=2")
        assert.throws(() => preflight(file), /membership index mismatch/)
        db.db.exec('UPDATE team_v2_members SET site=2 WHERE player_id=2;UPDATE team_v2_runs SET generation=2')
        await assert.rejects(migrateStorage(file, file + '.bad'), /generation mismatch/)
        assert(!fs.existsSync(file + '.bad'))
        db.db.exec('UPDATE team_v2_runs SET generation=1')
        db.transact(2, 0, (s) => (s.sharedTeamRun.lease = 5))
        assert.throws(() => preflight(file), /player binding/)
        db.transact(2, 0, (s) => (s.sharedTeamRun.lease = 4))
    } finally {
        db.close()
    }
    await migrateStorage(file, file + '.new')
    assert.deepEqual(preflight(file + '.new').shared, preflight(file).shared)
})
test('v5 migration rejects changed source evidence before publication even when player contents agree', async (t) => {
    const file = fixture(t),
        target = file + '.candidate'
    const source = new Store(file, { layoutVersion: 4 })
    try {
        source.login('first', () => ({ a: null, b: [], c: {} }))
        source.login('second', () => ({ value: 42 }))
        source.db.exec(
            `UPDATE players SET state=json_set(state,'$.combat',json('{"breakDamageElements":{"old":{}}}')) WHERE account_id=2`,
        )
    } finally {
        source.close()
    }
    // Corrupt only the private candidate between conversion and the independent reopen.
    const close = Store.prototype.close
    const inject = t.mock.method(Store.prototype, 'close', function () {
        if (this.db.name.startsWith(target + '.partial-') && this.layoutVersion === 4)
            this.db.exec("UPDATE player_extensions SET source_hash='bad' WHERE account_id=1 AND namespace='@migration'")
        return close.call(this)
    })
    await assert.rejects(migrateStorage(file, target), /Migration manifest mismatch: 1/)
    assert(!fs.existsSync(target))
    inject.mock.restore()
    const expected = preflight(file)
    await migrateStorage(file, target)
    const result = new Store(target)
    try {
        checkMigrationManifest(result.db, expected)
        assert.deepEqual(result.load(2).state.combat, {})
        result.db.exec(
            "UPDATE player_extensions SET payload=json_set(payload,'$.omitted',json('[1]')) WHERE namespace='@migration' AND account_id=1",
        )
        assert.throws(() => checkMigrationManifest(result.db, expected), /Migration manifest mismatch: 1/)
        result.db.exec("DELETE FROM player_extensions WHERE namespace='@migration'")
        assert.throws(() => checkMigrationManifest(result.db, expected), /Missing migration manifest/)
    } finally {
        result.close()
    }
})
test('v5 migration refuses leftover recovery files without deleting or publishing anything', async (t) => {
    const file = fixture(t),
        target = file + '.unused'
    const db = new Store(file)
    try {
        db.login('sidecar', seed)
    } finally {
        db.close()
    }
    const source = fs.readFileSync(file)
    for (const suffix of ['-wal', '-shm', '-journal']) {
        const destination = target + suffix + '.db'
        fs.writeFileSync(destination + suffix, 'previous database', { flag: 'wx' })
        await assert.rejects(migrateStorage(file, destination), { code: 'EEXIST' })
        assert.equal(fs.readFileSync(destination + suffix, 'utf8'), 'previous database')
        assert(!fs.existsSync(destination))
    }
    assert.deepEqual(fs.readFileSync(file), source)
    assert(!fs.readdirSync(path.dirname(file)).some((name) => name.includes('.partial-')))
})
test('v5 migration checks shared ledgers and rejects a changed audit row before publication', async (t) => {
    const file = fixture(t),
        target = file + '.new',
        back = file + '.back'
    const db = new Store(file, { layoutVersion: 4 })
    try {
        db.login('preserve-audit', seed)
        db.transact(1, 10705, (s) => {
            s.n = 4
        })
        db.db.exec(`INSERT INTO chat_messages(sender_id,chat_type,target_id,payload) VALUES(1,2,'100','{}');
        INSERT INTO sequences(name,value) VALUES('large',9223372036854775807);
        INSERT INTO store_batch_head(account_id,revision,batch_id) VALUES(1,1,'prior');
        CREATE TABLE team_v2_room_receipts(team_id INTEGER PRIMARY KEY,captain INTEGER,payload TEXT);
        INSERT INTO team_v2_room_receipts VALUES(3,1,'{}');
        CREATE TRIGGER mutate_audit AFTER UPDATE OF state ON players BEGIN UPDATE request_log SET status='tampered'; END`)
    } finally {
        db.close()
    }
    const before = preflight(file).shared
    assert.equal(before.request_log.count, 1)
    assert.equal(before.chat_messages.count, 1)
    await assert.rejects(migrateStorage(file, target), /Shared storage mismatch: request_log/)
    assert(!fs.existsSync(target))
    assert.deepEqual(preflight(file).shared, before)
    const source = new Store(file)
    try {
        source.db.exec('DROP TRIGGER mutate_audit')
    } finally {
        source.close()
    }
    await migrateStorage(file, target)
    assert.deepEqual(preflight(target).shared, before)
    await migrateStorage(target, back, { reverse: true })
    assert.deepEqual(preflight(back).shared, before)
})
test('v5 migration detects reordered world and combat keys even when their content hash agrees', () => {
    const original = { b: 1, a: 2 },
        reversed = { a: 2, b: 1 }
    for (const make of [
        (value) => ({ worldObjects: value }),
        (value) => ({ combat: { entities: value } }),
        (value) => ({ combat: { heroCooldowns: { actors: { hero: value } } } }),
        (value) => ({ combat: { hurt_receipts: { receipt: { recent: value } } } }),
    ]) {
        assert.equal(hash(make(original)), hash(make(reversed)))
        assert.notEqual(orderHash(make(original)), orderHash(make(reversed)))
    }
})
test('v4 copy migrates without gameplay, restart round-trips and export preserves old data', async (t) => {
    const file = fixture(t),
        out = file + '.new',
        back = file + '.back'
    const store = new Store(file, { layoutVersion: 4 })
    const original = seed()
    original['legacy/~flag'] = null
    original.emptyList = []
    original.emptyObject = {}
    store.login('sample', () => original)
    store.close()
    const bytes = fs.readFileSync(file)
    await migrateStorage(file, out)
    assert.deepEqual(fs.readFileSync(file), bytes)
    await assert.rejects(migrateStorage(file, out), /EEXIST/)
    const db = new Store(out)
    try {
        assert.equal(db.layoutVersion, 5)
        assert.deepEqual(db.load(1).state, original)
        const evidence = db.db
            .prepare("SELECT status,presence FROM player_extensions WHERE namespace='@migration'")
            .get()
        const presence = JSON.parse(evidence.presence)
        assert.equal(evidence.status, 'verified')
        assert.equal(presence['legacy/~flag'], 'null')
        assert.equal(presence.emptyList, 'empty-array')
        assert.equal(presence.emptyObject, 'empty-object')
        assert(!Object.hasOwn(presence, 'missing'))
        const meta = db.db.prepare(
            "SELECT owner,generation,codec_version FROM player_extensions WHERE namespace='ext.root' AND source_key=?",
        )
        assert.deepEqual(meta.get('legacy/~flag'), { owner: '/legacy~1~0flag', generation: 0, codec_version: 5 })
        assert.equal(
            db.db.prepare("SELECT hp FROM combat_states WHERE kind='vital' AND entity_key=?").get(guid).hp,
            120,
        )
        assert.equal(
            db.db.prepare("SELECT exact_value FROM player_extensions WHERE source_key='playerDamageProgress'").get()
                .exact_value,
            guid,
        )
        db.transact(1, 1, (s) => (s.world.pos.y = 99))
        assert.equal(meta.get('legacy/~flag').generation, 0)
        db.transact(1, 2, (s) => {
            s.unknown.feature.push(9)
        })
        assert.equal(meta.get('unknown').generation, 2)
        assert.equal(meta.get('legacy/~flag').generation, 0)
    } finally {
        db.close()
    }
    await migrateStorage(out, back, { reverse: true })
    original.world.pos.y = 99
    original.unknown.feature.push(9)
    const restored = new Store(back)
    try {
        assert.deepEqual(restored.load(1).state, original)
    } finally {
        restored.close()
    }
})
test('v5 actor columns clear on removal or type change and preserve legacy fields across rollback and reopen', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        state = seed()
    state.combat.entities[guid] = { hp: 100, uuid: guid, object_id: 5, marker: { v: 2 }, ['__proto__']: 7 }
    state.combat.breakValues = { [guid]: { val: 12, max_val: 18, chg_time_p: guid }, legacy: 0 }
    const edit = (s) => {
        const actor = s.combat.entities[guid]
        actor.hp = '80'
        actor.marker.v++
        delete actor.uuid
        s.combat.breakValues[guid].val = 0
        s.player.heros_info.battle_infos[0].sp = 0
    }
    try {
        db.login('actor-vector', () => state)
        const read = db.db.prepare("SELECT hp,uuid FROM combat_states WHERE kind='entities' AND entity_key=?")
        assert.deepEqual(read.get(guid), { hp: 100, uuid: guid })
        db.db.exec(
            "CREATE TEMP TRIGGER reject_actor AFTER UPDATE ON combat_states WHEN NEW.kind='entities' BEGIN SELECT RAISE(ABORT,'rollback actor'); END",
        )
        assert.throws(() => db.transact(1, 10705, edit), /rollback actor/)
        assert.deepEqual(db.load(1).state, state)
        db.db.exec('DROP TRIGGER reject_actor')
        db.transact(1, 10705, edit, { defer: true })
        await db.flushDeferred()
        edit(state)
        assert.deepEqual(read.get(guid), { hp: null, uuid: null })
        assert.deepEqual(db.load(1).state, state)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.deepEqual(again.load(1).state, state)
    } finally {
        again.close()
    }
})
test('v5 writes only changed rows, preserves pending G2 and rolls back on failed receipt', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5, flushIntervalMs: 60000 })
    try {
        db.login('sample', seed)
        db.db.exec(
            "CREATE TRIGGER no_cold BEFORE UPDATE ON player_extensions BEGIN SELECT RAISE(ABORT,'rewrote unrelated module'); END",
        )
        const hit = (n) =>
            db.transact(
                1,
                10705,
                (s) => {
                    s.combat.entities[guid].hp = n
                    s.player.heros_info.battle_infos[0].sp++
                    s.combat.breakDamageElements = { a: { n } }
                },
                { defer: true },
            )
        hit(98)
        const first = db.flushDeferred()
        hit(96)
        await first
        assert.equal(db.load(1).state.combat.entities[guid].hp, 96)
        assert.equal(db.db.prepare("SELECT hp FROM combat_states WHERE kind='entities'").get().hp, 98)
        db.flushPending()
        assert.equal(db.load(1).state.combat.breakDamageElements.a.n, 96)
        db.db.exec(
            "CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'receipt failed'); END",
        )
        assert.throws(
            () =>
                db.transact(1, 10705, (s) => {
                    s.world.pos.x = 14
                    s.combat.serverBreakHurtReceipts = { hit: true }
                    s.combat.entities[guid].hp = 0
                }),
            /receipt failed/,
        )
        assert.equal(db.load(1).state.world.pos.x, 4)
        assert.equal(db.load(1).state.combat.entities[guid].hp, 96)
        db.db.exec('DROP TRIGGER fail_receipt')
        db.transact(1, 10705, (s) => {
            delete s.combat.entities[guid]
            s.combat.hurt_receipts.receipt.recent = { 2: 'two' }
        })
    } finally {
        db.close()
    }
    const next = new Store(file)
    try {
        const s = next.load(1).state
        assert.equal(s.combat.breakDamageElements, undefined)
        assert.deepEqual(s.combat.entities, {})
        assert.equal(s.player.heros_info.battle_infos[0].sp, 7)
        assert.deepEqual(s.combat.hurt_receipts.receipt.recent, { 2: 'two' })
        assert.equal(s.combat.energyNaturalRemainders['33'], 2.35)
    } finally {
        next.close()
    }
})

test('v5 achievement dirty sources belong to a single draft and survive only its accepted lineage', () => {
    const tables = {}
    const entries = Object.freeze({})
    publishRows(entries)
    const base = { player: { basic_info: { id: 42 } }, achievements: { entries } }
    acceptAchievementSources(base, tables)
    const draft = forkAchievementSources(base, { ...base })
    markAchievementSource(draft, 'player-damage-total')
    markAchievementSource(draft, 'player-damage-total')
    assert.deepEqual([...pendingAchievementSources(draft, tables)], ['player-damage-total'])
    assert.equal(pendingAchievementSources(base, tables).size, 0)
    const next = forkAchievementSources(draft, { ...draft })
    acceptAchievementSources(next, tables)
    assert.equal(pendingAchievementSources(next, tables).size, 0)
    assert.equal(pendingAchievementSources(draft, tables).size, 1)
    assert.equal(pendingAchievementSources(draft, {}), undefined)
    assert.equal(pendingAchievementSources(structuredClone(draft), tables), undefined)
    draft.achievements = { entries: {} }
    assert.equal(pendingAchievementSources(draft, tables), undefined)
})
test('v5 notice source selection matches a full pass after in-place edits, debt, bag replacement and rollback', () => {
    const f = achievementFixture('notice-sources')
    try {
        const state = f.state()
        const entries = state.achievements.entries
        for (const row of Object.values(entries)) Object.freeze(row)
        publishRows(Object.freeze(entries))
        function stock(n) {
            const items = Object.freeze([Object.freeze({ itemid: 1000001, itemtype: 3, itemnum: n, guid: '1' })])
            publishRows(items)
            state.player.sbag_infos = { items }
        }
        function check() {
            const compare = (s, fast) => {
                const pushes = []
                notifyAchievements(
                    { tables: f.tables, state: s, now: 1800000000, pushBefore: (...p) => pushes.push(p) },
                    [],
                    fast,
                )
                return { pushes, ledger: s.achievements }
            }
            const expected = compare(structuredClone(state), false)
            assert.deepEqual(compare(state, true), expected)
        }
        stock(300)
        state.mallDebtPack = { debt_list: [{ item_id: 1000001, item_type: 3, item_debt: '100' }] }
        state.playerDamageProgress = { version: 1, total: '33', revision: 1, noticeRevision: 0 }
        check()
        check()
        assert.equal(achievementCatalogue(f.tables).always.size, 0)
        const prior = state.achievements
        assert(recordPlayerDamageReport({ state, tables: f.tables, now: 1800000000 }, 98n))
        assert.equal(state.playerDamageProgress.noticeRevision, 0)
        assert.ok(pendingAchievementSources(state, f.tables).has('player-damage-total'))
        state.mallDebtPack.debt_list[0].item_debt = '10'
        check()
        assert.equal(state.achievements.entries[5030005].value, 131)
        assert.equal(state.achievements.entries[2020026].value, 290)
        state.achievements = prior
        check()
        stock(500)
        check()
        assert.equal(state.achievements.entries[2020026].value, 490)
        delete state.mallDebtPack
        check()
        check()
        assert.equal(pendingAchievementSources(state, f.tables, 1800000000, new Map()).size, 0)
        state.specialMissProgress = { version: 1, count: '1' }
        markAchievementSource(state, 'special-miss')
        check()
        state.taskRecords ??= []
        state.taskRecords.push({
            task_id: f.tables
                .get('achievement')
                .find((row) => /^2007#\d+$/.test(row.finishCondition))
                .finishCondition.split('#')
                .map(Number)[1],
            count: 1,
        })
        markAchievementSource(state, 'completed-task')
        check()
    } finally {
        f.store.close()
    }
})
test('v5 achievement deadlines stay dormant until due, retry on rollback and reset on clock reversal', () => {
    const tables = {},
        entries = Object.freeze({})
    publishRows(entries)
    const s = { player: { basic_info: { id: 1 } }, achievements: { entries } }
    acceptAchievementSources(
        s,
        tables,
        10,
        new Map([
            ['shop-clear', 12],
            ['cult-rank', 20],
        ]),
    )
    const before = new Map()
    assert.equal(pendingAchievementSources(s, tables, 11, before).size, 0)
    assert.equal(before.get('shop-clear'), 12)
    const draft = forkAchievementSources(s, { ...s })
    const next = new Map()
    assert.deepEqual([...pendingAchievementSources(draft, tables, 12, next)], ['shop-clear'])
    assert.deepEqual([...next], [['cult-rank', 20]])
    acceptAchievementSources(draft, tables, 12, next)
    assert.ok(pendingAchievementSources(s, tables, 13, new Map()).has('shop-clear'))
    assert.equal(pendingAchievementSources(draft, tables, 13, new Map()).size, 0)
    assert.equal(pendingAchievementSources(draft, tables, 11, new Map()), undefined)
})
test('v5 shop observation schedules first opening and next reset from the actual quota window', () => {
    const slot = { slotId: 2, refreshType: 4, refreshTypeParam: 40000, limit: 1 }
    const start = 1800000000
    const rule = { definitions: [{ id: 1, start, slots: [slot], hour: 4 }] }
    const window = refreshWindow(slot, start, 4)
    const state = { shopPurchases: { '1:2': { period: window.start, count: 1 } } }
    const observe = (now) => {
        let due
        const result = shopClearAlternativeValue(state, rule, now, new Map(), (source, at) => {
            assert.equal(source, 'shop-clear')
            due = at
        })
        return [result, due]
    }
    assert.deepEqual(observe(start - 1), [0, start])
    assert.deepEqual(observe(start), [1, window.end])
    assert.equal(observe(window.end)[0], 0)
})
test('v5 dirty sources follow only same-session committed generations across flushes', async (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const f = achievementFixture('dirty-flush', file)
    const { store, session, tables } = f
    const id = session.id
    try {
        store.setOnline(id, true, session.token)
        const read = () => store.read(id, (s) => pendingAchievementSources(s, tables))
        const fork = (base) => forkAchievementSources(base, { ...base })
        const hit = (state) => assert(recordPlayerDamageReport({ state, tables, now: 1800000000 }, 33n))
        store.transact(
            id,
            10705,
            (state) => {
                acceptAchievementSources(state, tables)
                hit(state)
            },
            { defer: true, fork },
        )
        assert.ok(read().has('player-damage-total'))
        await store.flushDeferred()
        assert.ok(read().has('player-damage-total'))
        store.db.exec(
            "CREATE TEMP TRIGGER refuse_dirty BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'dirty rollback');END",
        )
        try {
            assert.throws(
                () =>
                    store.transact(
                        id,
                        11106,
                        (state) => {
                            hit(state)
                            acceptAchievementSources(state, tables)
                        },
                        { defer: true, fork, persistWhen: () => true },
                    ),
                /dirty rollback/,
            )
        } finally {
            store.db.exec('DROP TRIGGER refuse_dirty')
        }
        assert.ok(read().has('player-damage-total'))
        store.transact(id, 11106, (state) => acceptAchievementSources(state, tables), {
            defer: true,
            fork,
            persistWhen: () => true,
        })
        assert.equal(read().has('player-damage-total'), false)
        store.setOnline(id, true, 'different-owner')
        assert.equal(read(), undefined)
    } finally {
        store.close()
    }
})
test('v5 solo control keeps unfinished rows pending and commits a terminal achievement exactly once', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const f = achievementFixture('notice-progress', file)
    const { store, session, game, protocol, call } = f
    try {
        const m = f.state().player.group_mgrs.find((row) => row.type === 1)
        const uuid = m.groups.find((g) => g.id === m.cur_group).heros[0].hero_id
        const control = () => call('SwitchGroupControlEnd', { uuid })
        control()
        control()
        call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        store.flushPending()
        call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        const op = protocol.byName.get('CSProtoSwitchGroupControlEnd').id
        const original = game.handlers.get(op)
        // Isolate the durability boundary without awarding an in-game achievement.
        const id = 4294967001
        let finishTime = 0
        game.handlers.set(op, (c, r) => {
            const result = original(c, r)
            observeRows(c.state, 'achievements', 'entries', () => {
                writableRows(c.state.achievements, 'entries')[id] = {
                    value: finishTime ? 2 : 1,
                    finishTime,
                    claimed: false,
                }
                return [id]
            })
            return result
        })
        const saved = store.db
            .prepare("SELECT finish_time_s FROM achievements WHERE kind='achievements.entries' AND achievement_id=?")
            .pluck()
        control()
        const pending = store.pending.get(session.id)
        assert.equal(pending.state.achievements.entries[id].value, 1)
        assert.equal(saved.get(id), undefined)
        finishTime = 1800000000
        store.db.exec(
            "CREATE TEMP TRIGGER stop_terminal BEFORE INSERT ON achievements WHEN NEW.achievement_id=4294967001 BEGIN SELECT RAISE(ABORT,'failed terminal');END",
        )
        try {
            assert.throws(control, /failed terminal/)
        } finally {
            store.db.exec('DROP TRIGGER stop_terminal')
        }
        assert.equal(store.pending.get(session.id), pending)
        assert.equal(pending.state.achievements.entries[id].finishTime, 0)
        assert.equal(saved.get(id), undefined)
        control()
        assert.equal(store.pending.has(session.id), false)
        assert.equal(saved.get(id), finishTime)
        assert.equal(pending.state.achievements.entries[id].finishTime, 0)
    } finally {
        store.close()
    }
})
test('v5 10705 leaves validated assets untouched and rolls back a failed asset edit', (t) => {
    const file = fixture(t)
    new Store(file, { layoutVersion: 5 }).close()
    const f = achievementFixture('v5-report', file)
    try {
        const { store, session, game, call } = f
        const pulse = () => call('BattleInfoReduce', { base_time: '1800000000000', battle_info: [] })
        const manager = f.state().player.group_mgrs.find((m) => m.type === 1)
        const uuid = manager.groups.find((g) => g.id === manager.cur_group).heros[0].hero_id
        const control = () => call('SwitchGroupControlEnd', { uuid })
        control()
        control()
        pulse()
        store.flushPending()
        const borrowed = store.read(session.id, (s) => s.tasks)
        assert(borrowed.length > 0 && Object.isFrozen(borrowed))
        pulse()
        const base = store.pending.get(session.id).state
        assert.equal(base.tasks, borrowed)
        const key = (i) => String(4294967296 + i)
        base.combat = forkCombatJournal({
            ...base.combat,
            breakDamageElements: Object.fromEntries(
                Array.from({ length: 2048 }, (_, i) => [key(i), ownDamageRecord({ snapshot: {}, i })]),
            ),
        })
        const bag = base.player.sbag_infos
        assert(Object.isFrozen(bag))
        const controlId = f.protocol.byName.get('CSProtoSwitchGroupControlEnd').id
        const original = game.handlers.get(controlId)
        const entries = base.achievements.entries
        assert(Object.isFrozen(entries))
        game.handlers.set(controlId, (c) => {
            assert.ok(Object.getOwnPropertyDescriptor(c.state.player, 'sbag_infos').get)
            assert.notEqual(c.state.achievements, base.achievements)
            assert.equal(readBag(c.state.player), bag)
            assert.equal(readDraftField(c.state.achievements, 'entries'), entries)
            writableRows(c.state.achievements, 'entries').temporary = { value: 1 }
            // The request reads its battle on demand; the first write detaches it.
            assert.ok(Object.getOwnPropertyDescriptor(c.state.combat, 'breakDamageElements').get)
            c.state.combat.breakDamageElements[key(2048)] = { i: 2048 }
            assert.equal(Object.getOwnPropertyDescriptor(c.state.combat, 'breakDamageElements').get, undefined)
            assert.equal(damageRecord(c.state.combat, key(2048)).i, 2048)
            assert.equal(damageRecord(base.combat, key(2048)), undefined)
            c.state.player.sbag_infos.items.push({ guid: '900' })
            assert.notEqual(readBag(c.state.player), bag)
            throw Error('cancel control')
        })
        assert.throws(control, /cancel control/)
        assert.equal(store.pending.get(session.id).state, base)
        assert.equal(entries.temporary, undefined)
        assert(!bag.items.some((item) => item.guid === '900'))
        assert.equal(damageRecord(base.combat, key(2048)), undefined)
        // That write had to open the history. The real request below must not.
        base.combat = forkCombatJournal(base.combat)
        game.handlers.set(controlId, (c, r) => {
            assert.ok(Object.getOwnPropertyDescriptor(c.state.player, 'sbag_infos').get)
            return original(c, r)
        })
        control()
        game.handlers.set(controlId, original)
        const battle = store.pending.get(session.id).state.combat
        assert(sharesDamageJournal(base.combat, battle))
        assert.equal(store.pending.get(session.id).state.achievements.entries, entries)
        assert.equal(damageRecord(battle, key(0)).i, 0)
        assert.equal(damageRecord(battle, key(2048)), undefined)
        assert.equal(store.pending.get(session.id).state.player.sbag_infos, bag)
        const handler = game.handlers.get(10705)
        let deferred = false
        game.handlers.set(10705, (c, r) => {
            deferred = !!Object.getOwnPropertyDescriptor(c.state.player, 'sbag_infos').get
            return handler(c, r)
        })
        pulse()
        assert(deferred)
        const current = store.pending.get(session.id)
        assert.equal(current.state.player.sbag_infos, bag)
        game.handlers.set(10705, (c) => {
            c.state.player.sbag_infos.items.push({ guid: '987', itemid: 300000, itemtype: 3, itemnum: 1 })
            throw Error('cancel battle reward')
        })
        assert.throws(pulse, /cancel battle reward/)
        assert.equal(store.pending.get(session.id), current)
        assert(!bag.items.some((r) => r.guid === '987'))
        game.handlers.set(10705, (c) => {
            c.state.player.sbag_infos.items.push({ guid: '987', itemid: 300000, itemtype: 3, itemnum: 1 })
            return {}
        })
        const packets = pulse()
        assert(packets.some((p) => p.id === 5008))
        store.flushPending()
        assert(store.load(session.id).state.player.sbag_infos.items.some((x) => x.guid === '987'))
        const index = borrowed.findIndex((t) => t.nodes.length)
        assert(index >= 0)
        store.transact(session.id, 0, (s) => {
            s.tasks[index].nodes[0].node_values.push(0xdeadbeef)
        })
        const stale = store.read(session.id, (s) => s.tasks)
        assert(Object.isFrozen(stale[index]))
        const update = (abort) =>
            store.transact(
                session.id,
                0,
                (s) => {
                    const changed = refreshTaskProgress(f.tables, s)
                    assert(changed.includes(s.tasks[index]))
                    if (abort) throw Error('abort task')
                },
                { defer: true, fork: (base) => ({ ...base }) },
            )
        assert.throws(() => update(true), /abort task/)
        assert.equal(
            store.read(session.id, (s) => s.tasks),
            stale,
        )
        update(false)
        const repaired = store.read(session.id, (s) => s.tasks)
        assert.equal(stale[index].nodes[0].node_values.at(-1), 0xdeadbeef)
        assert.deepEqual(repaired[index], borrowed[index])
        stale.forEach((t, i) => {
            if (i !== index) assert.equal(repaired[i], t)
        })
        store.flushPending()
        assert.deepEqual(store.load(session.id).state.tasks[index], repaired[index])
    } finally {
        f.store.close()
    }
})

test('v5 solo energy cache rebuilds after reopen without changing balances, clocks or fractional carry', async (t) => {
    const file = fixture(t),
        f = hitSpFixture('derived-energy', { pets: true, storage: { file, layoutVersion: 5 } })
    const db = f.store,
        id = f.account,
        hero = f.heroes[0]
    const count = () =>
        db.db
            .prepare(
                "SELECT count(*) FROM combat_states WHERE kind='energySpec' OR entity_key IN ('energySpecs','energyActorKey')",
            )
            .pluck()
            .get()
    let live
    try {
        db.setOnline(id, true, 'energy')
        db.transact(id, 0, (s) => {
            delete s.combat.energySpecs
            delete s.combat.energyActorKey
        })
        f.attributes(hero, { 110: 4170 })
        f.call('PlayerHatredIncSync', { inc: true, info: { id: String(id), target_obj_ids: [f.targets[0]] } })
        f.advance(1750)
        f.call('BattleInfoReduce', { base_time: String(f.time()), battle_info: [] })
        await db.flushDeferred()
        live = f.state()
        assert(live.combat.energyNaturalRemainders[hero] > 0)
        assert.equal(live.combat.energySpecs[f.petIds[0]].owner, hero)
        assert.equal(count(), 0)
        f.state().combat.energySpecs[hero].maxSp = 1
        assert.deepEqual(f.state().combat.energySpecs, live.combat.energySpecs)
        db.transact(id, 0, (s) => {
            s.auditProbe = 1
        })
        assert.equal(count(), 0)
        db.db.exec(
            "CREATE TRIGGER reject_cache BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'cache rollback'); END",
        )
        assert.throws(
            () =>
                db.transact(id, 0, (s) => {
                    delete s.combat.energySpecs
                }),
            /cache rollback/,
        )
        db.db.exec('DROP TRIGGER reject_cache')
        assert.deepEqual(f.state().combat.energySpecs, live.combat.energySpecs)
        db.transact(
            id,
            10705,
            (s) => {
                s.auditProbe++
            },
            { defer: true },
        )
        const saving = db.flushDeferred()
        assert(f.state().combat.energySpecs)
        db.setOnline(id, true, 'replacement')
        assert.equal(f.state().combat.energySpecs, undefined)
        await saving
        assert.equal(f.state().combat.energyActorKey, undefined)
        assert.equal(count(), 0)
        assert.deepEqual(f.state().combat.energyNaturalRemainders, live.combat.energyNaturalRemainders)
    } finally {
        await db.closeAsync()
    }
    const again = new Store(file)
    try {
        const cold = again.load(id).state
        assert.equal(cold.combat.energySpecs, undefined)
        assert.equal(cold.combat.energyActorKey, undefined)
        for (const key of [
            'energyRemainders',
            'energyNaturalRemainders',
            'energyUpdatedAtMs',
            'energyLocalTimeMs',
            'petSp',
        ])
            assert.deepEqual(cold.combat[key], live.combat[key])
        assert.deepEqual(cold.player.heros_info.battle_infos, live.player.heros_info.battle_infos)
        const simulate = (state) => {
            resetCombatEnergyClock(state)
            const changed = new Map()
            for (const ms of [f.time() + 60000, f.time() + 62500]) {
                advanceCombatEnergy(
                    { state, tables: f.tables, now: Math.floor(ms / 1000), arena_now_ms: ms },
                    state.combat,
                    changed,
                )
            }
            const b = state.combat
            return [
                b.energySpecs,
                b.energyActorKey,
                b.energyRemainders,
                b.energyNaturalRemainders,
                b.petSp,
                state.player.heros_info.battle_infos,
                changed,
                nextCombatEnergyAt(f.tables, state, f.time() + 62500),
            ]
        }
        assert.deepEqual(simulate(cold), simulate(live))
    } finally {
        again.close()
    }
})
test('v5 stores one energy row per actor, keeps legacy rates and rolls back a changed pet owner', async (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5 })
    const data = seed()
    const pet = '9007199254740997'
    data.combat.energyModel = 3
    data.combat.energyActorKey = guid + ':' + pet
    data.combat.energySpecs = {
        [guid]: { kind: 'hero', maxSp: 100, rate: 4170 },
        [pet]: {
            kind: 'pet',
            owner: guid,
            maxSp: 95,
            bases: { 6: { base: 5.25, extra: 0, percent: 0.10000000149011612 } },
        },
    }
    try {
        db.login('energy-actor', () => data)
        db.setOnline(1, true, 'legacy-owner')
        const owners = db.db
            .prepare("SELECT owner_guid FROM combat_states WHERE kind='energySpec' ORDER BY ordinal")
            .pluck()
        assert.deepEqual(owners.all(), [null, guid])
        db.db.exec(
            `CREATE TRIGGER protect_actor BEFORE UPDATE ON combat_states WHEN OLD.kind='energySpec' AND OLD.owner_guid IS NULL BEGIN SELECT RAISE(ABORT,'unchanged actor'); END`,
        )
        const edit = (s) => {
            s.combat.energySpecs[pet].owner = '8'
        }
        assert.throws(
            () =>
                db.transact(1, 0, (s) => {
                    edit(s)
                    throw Error('cancel owner')
                }),
            /cancel owner/,
        )
        assert.deepEqual(db.load(1).state.combat.energySpecs, data.combat.energySpecs)
        db.transact(1, 10705, edit, { defer: true })
        await db.flushDeferred()
        assert.deepEqual(owners.all(), [null, '8'])
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        data.combat.energySpecs[pet].owner = '8'
        assert.deepEqual(again.load(1).state, data)
    } finally {
        again.close()
    }
})
test('v5 active effect blocks isolate report forks, survive order changes and fall back on replacement', () => {
    const key = (i) => String(9007199254740993n + BigInt(i))
    const base = { elements: Object.fromEntries(Array.from({ length: 128 }, (_, i) => [key(i), { i }])) }
    const draft = forkCombatJournal(base, false, true),
        cursor = {}
    for (let i = 0; i < 128; i++) writeEffect(draft, key(i), undefined, cursor)
    writeEffect(draft, key(128), { i: 128 }, cursor)
    const next = forkCombatJournal(draft, true)
    writeEffect(next, key(128), { i: 129 }, {})
    assert.equal(effectRecord(draft, key(128)).i, 128)
    assert.equal(effectRecord(next, key(128)).i, 129)
    assert.ok(Object.getOwnPropertyDescriptor(draft, 'elements').get)
    assert.equal(Object.keys(base.elements).length, 128)
    assert.deepEqual(Object.keys(draft.elements), [key(128)])
    next.elements = { 7: { i: 7 } }
    assert.equal(effectRecord(next, key(128)), undefined)
    assert.equal(effectRecord(next, '7').i, 7)
    const legacy = forkCombatJournal({ elements: { ...base.elements, ...next.elements } }, false, true)
    assert.equal(Object.keys(legacy.elements)[0], '7')
    assert.equal(Object.getOwnPropertyDescriptor(legacy, 'elements').get, undefined)
})
test('v5 active effect cap keeps 10705 order on reinsert, invalid report, mixed keys and flush', async (t) => {
    const file = fixture(t),
        f = hitSpFixture('active-cow', { storage: { file, layoutVersion: 5 } })
    const ids = Array.from({ length: 2051 }, (_, i) => String(9007199254740993n + BigInt(i)))
    const target = f.targets[0]
    const call = (...events) =>
        f.call('BattleInfoReduce', {
            base_time: String(f.time()),
            uint64_dic: [target, '532043002', ...events.map(([id]) => id)],
            battle_info: events.map(([, op], i) => ({
                element_info: {
                    op,
                    tar_id: '1',
                    uniqueId: String(i + 3),
                    ...(op === 2 ? {} : { buff: { cfg_id: 2, begin_time: '0' } }),
                },
            })),
        })
    let saved
    try {
        f.store.transact(f.account, 0, (s) => {
            s.combat.elements = Object.fromEntries(
                ids
                    .slice(0, 2048)
                    .map((uniqueId) => [uniqueId, { uniqueId, tar_id: target, buff: { cfg_id: 532043002, layer: 2 } }]),
            )
        })
        call([ids[0], 3], [ids[1], 2], [ids[1], 1], [ids[2048], 1])
        const pending = f.store.pending.get(f.account).state.combat
        assert.ok(Object.getOwnPropertyDescriptor(pending, 'elements').get)
        assert.equal(effectRecord(pending, ids[0]), undefined)
        assert.equal(effectRecord(pending, ids[1]).op, 1)
        assert.throws(() => call([ids[2], 2], [ids[2049], 1], [ids[3], 11]), /supported execution path/)
        assert.equal(f.store.pending.get(f.account).state.combat, pending)
        assert.equal(effectRecord(pending, ids[2]).buff.layer, 2)
        assert.equal(effectRecord(pending, ids[2049]), undefined)
        call([ids[2], 3], [ids[2049], 1])
        await f.store.flushDeferred()
        assert.deepEqual(Object.keys(f.state().combat.elements), [...ids.slice(3, 2048), ids[1], ids[2048], ids[2049]])
        call(['7', 1], [ids[2050], 1])
        await f.store.flushDeferred()
        saved = f.state().combat.elements
        assert.deepEqual(Object.keys(saved), [...ids.slice(4, 2048), ids[1], ...ids.slice(2048)])
    } finally {
        f.close()
    }
    const db = new Store(file)
    try {
        assert.deepEqual(Object.entries(db.load(f.account).state.combat.elements), Object.entries(saved))
    } finally {
        db.close()
    }
})
test('v5 effect eviction preserves unchanged blocks across cold load, rollback and asynchronous flush', async (t) => {
    const file = fixture(t),
        data = seed()
    const effect = (i) => ({ tar_id: '9', buff: { layer: i } })
    data.combat.elements = Object.fromEntries(Array.from({ length: 2048 }, (_, i) => ['e' + i, effect(i)]))
    const initial = new Store(file, { layoutVersion: 5 })
    try {
        initial.login('sample', () => data)
    } finally {
        initial.close()
    }
    const store = new Store(file)
    try {
        // The asynchronous writer uses a different SQLite connection.
        store.db.exec(`CREATE TABLE touched(k TEXT);
            CREATE TRIGGER changed AFTER UPDATE ON combat_states WHEN NEW.kind='effectBlock'
              BEGIN INSERT INTO touched VALUES(NEW.entity_key); END;
            CREATE TRIGGER added AFTER INSERT ON combat_states WHEN NEW.kind='effectBlock'
              BEGIN INSERT INTO touched VALUES(NEW.entity_key); END;
            CREATE TRIGGER removed AFTER DELETE ON combat_states WHEN OLD.kind='effectBlock'
              BEGIN INSERT INTO touched VALUES(OLD.entity_key); END;`)
        const shift = (s) => {
            delete s.combat.elements.e0
            s.combat.elements.e2048 = effect(2048)
        }
        assert.throws(
            () =>
                store.transact(
                    1,
                    10705,
                    (s) => {
                        shift(s)
                        throw Error('abort effects')
                    },
                    { defer: true },
                ),
            /abort effects/,
        )
        assert.deepEqual(store.load(1).state.combat.elements, data.combat.elements)
        store.transact(1, 10705, shift, { defer: true })
        await store.flushDeferred()
        shift(data)
        assert.deepEqual(store.load(1).state.combat.elements, data.combat.elements)
        const touched = store.db.prepare('SELECT k FROM touched ORDER BY k').pluck().all()
        assert.equal(touched.length, 2)
        assert.deepEqual(touched, ['0', '85'])
    } finally {
        store.close()
    }
    const reopened = new Store(file)
    try {
        const actual = reopened.load(1).state.combat.elements
        assert.deepEqual(Object.keys(actual), Object.keys(data.combat.elements))
        assert.deepEqual(actual, data.combat.elements)
    } finally {
        reopened.close()
    }
})
test('v5 bounded effects preserve order, owner changes, removal and exact SP after asynchronous flush', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        initial = seed()
    initial.combat.elements = Object.fromEntries(
        Array.from({ length: 55 }, (_, i) => [
            'e' + i,
            { tar_id: String(Math.floor(i / 30)), buff: { layer: 2, trace: 'x'.repeat(600) } },
        ]),
    )
    initial.combat.energyRemainders = { a: 0.10000000149011612 }
    const edit = (s) => {
        delete s.combat.elements.e2
        s.combat.elements.e34.buff.layer++
        s.combat.elements.e29.tar_id = '3'
    }
    try {
        db.login('effects', () => initial)
        db.transact(1, 10705, edit, { defer: true })
        await db.flushDeferred()
        edit(initial)
        assert(db.db.prepare("SELECT 1 FROM combat_states WHERE kind='effectBlock' AND typeof(payload)='blob'").get())
        assert.equal(
            db.db.prepare("SELECT energy_remainder FROM combat_states WHERE kind='energyRemainders'").get()
                .energy_remainder,
            String(initial.combat.energyRemainders.a),
        )
        assert.deepEqual(db.load(1).state, initial)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        const after = again.load(1).state
        assert.deepEqual(after, initial)
        assert.deepEqual(Object.keys(after.combat.elements), Object.keys(initial.combat.elements))
    } finally {
        again.close()
    }
})
test('v5 seals only private blocks during flush and detaches nested skill snapshots', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        data = seed()
    const key = (i) => String(5000000000 + i)
    const rows = (data.combat.breakDamageElements = Object.fromEntries(
        Array.from({ length: 2048 }, (_, i) => [key(i), { n: i }]),
    ))
    const fork = (base) => ({ ...base, combat: forkCombatJournal(base.combat) })
    try {
        db.login('journal', () => seed())
        db.setOnline(1, true, 'journal-owner')
        let bytes = 0
        const post = Worker.prototype.postMessage
        t.mock.method(Worker.prototype, 'postMessage', function (msg, ...args) {
            if (msg.rows) bytes = serialize(msg.rows).length
            return post.call(this, msg, ...args)
        })
        db.transact(1, 0, (s) => {
            s.combat.breakDamageElements = rows
        })
        const imported = { snapshot: { actor: { v: 1 } } }
        db.transact(
            1,
            0,
            (s) => {
                assert(writeDamageRecord(s.combat, key(2048), imported))
                assert(writeDamageRecord(s.combat, key(2049), ownDamageRecord({ snapshot: {}, n: 10 })))
            },
            { defer: true, fork },
        )
        const first = db.flushDeferred()
        const metrics = db.storageStats()
        assert(bytes > 0)
        assert.equal(metrics.inFlight.serializedBytes, bytes)
        assert.equal(metrics.inFlight.accounts, 1)
        assert.equal(metrics.inFlight.changedRows, 2)
        assert.equal(metrics.cache.active.accounts, 1)
        assert.equal(metrics.pendingAccounts, 1)
        assert.equal(metrics.committedJournals.offlineEntries, 0)
        imported.snapshot.actor.v = 50
        await first
        assert.equal(db.storageStats().inFlight.serializedBytes, 0)
        assert.deepEqual(db.storageStats().committedJournals.histories, [
            { id: 1, epoch: 4, revision: 2, entries: 2048, online: true },
        ])
        const initial = db.load(1).state.combat.breakDamageElements
        assert.equal(initial[key(2048)].snapshot.actor.v, 1)
        assert.equal(initial[key(0)], undefined)
        initial[key(2049)].n = 60
        assert.equal(
            db.read(1, (s) => damageRecord(s.combat, key(2049)).n),
            10,
        )
        db.transact(1, 0, (s) => writeDamageRecord(s.combat, key(2050), { n: 3 }), { defer: true, fork })
        const next = db.flushDeferred()
        db.transact(1, 0, (s) => writeDamageRecord(s.combat, key(2051), { n: 4 }), { defer: true, fork })
        await next
        db.flushPending()
        const after = db.load(1).state.combat.breakDamageElements
        assert.equal(Object.keys(after).length, 2048)
        assert.deepEqual(Object.keys(after).slice(-2), [key(2050), key(2051)])
        db.setOnline(1, false)
        assert.equal(db.storageStats().committedJournals.offlineEntries, 2048)
        assert.equal(db.storageStats().cache.active.accounts, 0)
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        assert.equal(again.load(1).state.combat.breakDamageElements, undefined)
    } finally {
        again.close()
    }
})
test('v5 Break rows preserve old payloads, explicit zero, fractional points and generation changes', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        initial = seed()
    const b = initial.combat
    b.serverBreakLocks = { [guid]: { generation: 2, percent: 500, unknown: true }, other: { generation: 4 } }
    b.serverBreakCounts = { [guid]: { generation: 2, count: 7 } }
    b.serverBreaks = {
        [guid]: { generation: 2, pack_id: 12, value: 10.125, count: 7, weak_state: 1, last_tick_ms: 123 },
    }
    try {
        db.login('break-columns', () => initial)
        const q = db.db.prepare(
            'SELECT generation,break_percent,break_count,break_value,payload FROM combat_states WHERE kind=? AND entity_key=?',
        )
        assert.equal(q.get('serverBreakLocks', guid).break_percent, 500)
        assert.equal(q.get('serverBreakLocks', 'other').break_percent, null)
        assert.equal(q.get('serverBreakCounts', guid).break_count, 7)
        assert.equal(JSON.parse(q.get('serverBreaks', guid).payload).value, 10.125)
        // Simulate the previous v5 format, before the first typed update.
        db.db
            .prepare(
                "UPDATE combat_states SET generation=NULL,break_percent=NULL,payload=? WHERE kind='serverBreakLocks' AND entity_key=?",
            )
            .run(JSON.stringify(b.serverBreakLocks[guid]), guid)
    } finally {
        db.close()
    }
    const resumed = new Store(file)
    const update = (s) => {
        s.combat.serverBreakLocks[guid] = { generation: 3, percent: 0, unknown: true }
        s.combat.serverBreaks[guid].value = 0
        delete s.combat.serverBreakCounts[guid].count
    }
    try {
        assert.deepEqual(resumed.load(1).state, initial)
        resumed.db.exec(
            "CREATE TEMP TRIGGER reject_break AFTER UPDATE OF break_percent ON combat_states BEGIN SELECT RAISE(ABORT,'rollback break'); END",
        )
        assert.throws(() => resumed.transact(1, 0, update), /rollback break/)
        assert.deepEqual(resumed.load(1).state, initial)
        resumed.db.exec('DROP TRIGGER reject_break')
        resumed.transact(1, 0, update, { defer: true })
        await resumed.flushDeferred()
        assert.deepEqual(
            resumed.db
                .prepare(
                    "SELECT generation,break_percent,payload FROM combat_states WHERE kind='serverBreakLocks' AND entity_key=?",
                )
                .raw()
                .get(guid),
            [3, 0, '{"unknown":true}'],
        )
        assert.equal(
            resumed.db.prepare("SELECT break_value FROM combat_states WHERE kind='serverBreaks'").pluck().get(),
            0,
        )
    } finally {
        await resumed.closeAsync()
    }
    const after = new Store(file)
    try {
        update(initial)
        assert.deepEqual(after.load(1).state, initial)
        after.db
            .prepare("UPDATE combat_states SET payload=? WHERE kind='serverBreakLocks' AND entity_key=?")
            .run('{"percent":500}', guid)
        const reader = new CombatLayout(after.db)
        assert.throws(() => reader.validateLogin(1, after.playerById.get(1)), /Conflicting combat column percent/)
    } finally {
        after.close()
    }
})
test('v5 native Break receipts share untouched blocks and survive draft failure and reconnect', async (t) => {
    const file = fixture(t),
        db = new Store(file, { layoutVersion: 5 }),
        data = seed()
    const key = (i) => JSON.stringify([4, 2, guid, String(i), i + 1])
    const rows = Array.from({ length: 2048 }, (_, i) => [key(i), true])
    data.combat.serverBreakHurtReceipts = Object.fromEntries(rows)
    const fork = (s) => ({ ...s, combat: forkCombatJournal(s.combat) })
    try {
        db.login('receipts', () => data)
        db.setOnline(1, true, 'first')
        db.transact(
            1,
            10705,
            (s) => {
                assert.equal(recordBreakReceipt(s.combat, key(0)), false)
                assert.equal(recordBreakReceipt(s.combat, key(2048)), true)
            },
            { fork, defer: true },
        )
        const first = db.pending.get(1).state.combat
        assert.throws(
            () =>
                db.transact(
                    1,
                    10705,
                    (s) => {
                        assert.equal(recordBreakReceipt(s.combat, key(2048)), false)
                        for (let i = 2049; i <= 2114; i++) assert.equal(recordBreakReceipt(s.combat, key(i)), true)
                        throw Error('reject after block boundary')
                    },
                    { fork, defer: true },
                ),
            /reject after block boundary/,
        )
        assert.equal(db.pending.get(1).state.combat, first)
        const retained = forkCombatJournal(first, true)
        assert.equal(recordBreakReceipt(retained, key(1)), false)
        assert.equal(recordBreakReceipt(retained, key(2048)), false)
        assert.equal(recordBreakReceipt(retained, key(0)), true)
        const exposed = retained.serverBreakHurtReceipts
        delete exposed[key(2)]
        assert.equal(recordBreakReceipt(retained, key(2)), null)
        db.transact(
            1,
            10705,
            (s) => {
                assert.equal(recordBreakReceipt(s.combat, key(2)), false)
                for (let i = 2049; i <= 2114; i++) assert.equal(recordBreakReceipt(s.combat, key(i)), true)
            },
            { fork, defer: true },
        )
        assert.deepEqual(
            Object.keys(first.serverBreakHurtReceipts),
            Array.from({ length: 2048 }, (_, i) => key(i + 1)),
        )
        const staged = db.pending.get(1).state.combat
        await db.flushDeferred()
        // The immutable write projection must not force the public dictionary open.
        assert.equal(recordBreakReceipt(forkCombatJournal(staged, true), key(2114)), false)
        db.setOnline(1, false, 'first')
    } finally {
        await db.closeAsync()
    }
    const reopened = new Store(file)
    try {
        const battle = reopened.load(1).state.combat
        assert.deepEqual(
            Object.keys(battle.serverBreakHurtReceipts),
            Array.from({ length: 2048 }, (_, i) => key(i + 67)),
        )
        assert.equal(recordBreakReceipt(forkCombatJournal(battle), key(2114)), false)
        battle.serverBreakHurtReceipts[7] = true
        delete battle.serverBreakHurtReceipts[key(2114)]
        assert.equal(recordBreakReceipt(forkCombatJournal(battle), key(2114)), null)
    } finally {
        reopened.close()
    }
})
test('receipt blocks preserve 2048 entries and exact order through eviction, reopen and rollback', (t) => {
    const file = fixture(t)
    const db = new Store(file, { layoutVersion: 5 })
    const data = seed()
    const saved = Object.fromEntries(Array.from({ length: 2048 }, (_, i) => ['4:' + i, true]))
    data.combat.serverBreakHurtReceipts = saved
    try {
        db.login('sample', () => data)
        assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM receipts WHERE domain='breakBlock'").get().n, 32)
        db.db.exec(`CREATE TEMP TABLE touched(key TEXT);
            CREATE TEMP TRIGGER changed AFTER UPDATE ON receipts WHEN NEW.domain='breakBlock'
              BEGIN INSERT INTO touched VALUES(NEW.source_key); END;
            CREATE TEMP TRIGGER added AFTER INSERT ON receipts WHEN NEW.domain='breakBlock'
              BEGIN INSERT INTO touched VALUES(NEW.source_key); END;
            CREATE TEMP TRIGGER removed AFTER DELETE ON receipts WHEN OLD.domain='breakBlock'
              BEGIN INSERT INTO touched VALUES(OLD.source_key); END;`)
        db.transact(
            1,
            10705,
            (s) => {
                delete s.combat.serverBreakHurtReceipts['4:0']
                s.combat.serverBreakHurtReceipts['4:2048'] = true
            },
            { defer: true },
        )
        db.flushPending()
        assert.deepEqual(db.db.prepare('SELECT key FROM touched ORDER BY key').pluck().all(), ['0', '32'])
        assert.throws(
            () =>
                db.transact(1, 10705, (s) => {
                    s.combat.serverBreakHurtReceipts = {}
                    throw Error('cancel')
                }),
            /cancel/,
        )
    } finally {
        db.close()
    }
    const again = new Store(file)
    try {
        const after = again.load(1).state.combat
        assert.deepEqual(Object.keys(after.serverBreakHurtReceipts), [...Object.keys(saved).slice(1), '4:2048'])
        assert.deepEqual(after.hurt_receipts, data.combat.hurt_receipts)
        const recent = after.hurt_receipts.receipt.recent
        recent[1] = 'dirty'
        assert.equal(again.load(1).state.combat.hurt_receipts.receipt.recent[1], 'one')
        again.transact(1, 10705, (s) => {
            s.combat.hurt_receipts.receipt.recent = JSON.parse('{"__proto__":"safe","1":{"legacy":[1]}}')
        })
        const legacy = again.load(1).state.combat.hurt_receipts.receipt.recent
        assert.equal(Object.getPrototypeOf(legacy), Object.prototype)
        assert.equal(legacy.__proto__, 'safe')
        legacy[1].legacy.push(2)
        assert.deepEqual(again.load(1).state.combat.hurt_receipts.receipt.recent[1].legacy, [1])
        const expected = Object.keys(after.serverBreakHurtReceipts)
        for (const n of [63, 1, 70]) {
            again.transact(1, 10705, (s) => {
                for (let i = 0; i < n; i++) {
                    delete s.combat.serverBreakHurtReceipts[expected.shift()]
                    const key = '4:' + (Number(expected.at(-1).slice(2)) + 1)
                    s.combat.serverBreakHurtReceipts[key] = true
                    expected.push(key)
                }
            })
            assert.deepEqual(Object.keys(again.load(1).state.combat.serverBreakHurtReceipts), expected)
        }
    } finally {
        again.close()
    }
})
