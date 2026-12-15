import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { unlockAutomaticTasks } from '../src/tasks.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { queryDraft, isQueryDraft } from '../src/query-draft.js'
import { publishCombatEnemyActivations, replayCombatEnemyTerminals } from '../src/handlers/world-combat.js'
import { CombatLayout } from '../src/combat-layout.js'
import { managePets, petView } from '../src/roster-draft.js'
import { publishHeroCooldowns } from '../src/hero-cooldowns.js'
import { settleCombatEnergy } from '../src/combat-energy.js'

const config = configuration()

test('scene cooldown and energy publication read a managed roster without opening every pet', () => {
    const pets = Object.freeze([Object.freeze({ guid: '1', hero_id: '0', config_id: 500001 })]),
        state = {
            world: { map_id: 100 },
            player: {
                group_mgrs: [{ type: 1, cur_group: 1, groups: [{ id: 1, control: '0', heros: [] }] }],
                heros_info: { heros: [], battle_infos: [] },
            },
            pets,
            combat: {
                map_id: 100,
                heroCooldowns: { version: 1, actors: {} },
                energyModel: 3,
                energyActorKey: '',
                energySpecs: {},
            },
        },
        context = {
            state,
            now: 1800000000,
            arena_now_ms: 1800000000000,
            tables: new Tables(config.tables),
            push() {
                throw Error('unexpected packet')
            },
        }
    managePets(state, () => {
        throw Error('whole roster opened')
    })
    assert.equal(publishHeroCooldowns(context), 0)
    assert.equal(settleCombatEnergy(context), 0)
    assert.equal(petView(state), pets)
})

test('first AOI runs its callback but packs only proved domains, with mixed-write fallback and rollback', () => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        pack = CombatLayout.prototype.packPresence,
        full = CombatLayout.prototype.pack,
        observation = { key: {}, reuse: () => false, clean: () => false }
    let narrow = 0,
        calls = 0,
        fullCalls = 0
    CombatLayout.prototype.pack = function (...args) {
        fullCalls++
        return full.apply(this, args)
    }
    CombatLayout.prototype.packPresence = function (...args) {
        const result = pack.apply(this, args)
        if (result) narrow++
        return result
    }
    try {
        store.login('first-aoi-domains', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            legacy: { n: 1 },
            combat: {
                map_id: 100,
                runtimeEpoch: 1,
                nextEnemyGeneration: 1,
                enemyActivations: {},
                entities: {},
                enemyTerminals: {},
            },
            worldObjectAoi: {
                version: 1,
                connection_hash: 'a'.repeat(64),
                scene: { map_id: 100, runtime_epoch: 1 },
                agents: {},
            },
        }))
        store.setOnline(1, true, 'first-aoi-domains')
        // Establish the committed entry generation, as the real login does.
        store.transact(1, 5001, () => {}, { local: true, managedRows: true })
        const entryPacks = fullCalls
        const write = (id, mixed = false, sourceKind = 'runtime') =>
            store.transact(
                1,
                11234,
                (state) => {
                    calls++
                    state.worldObjectAoi.agents[id] = { agent_uid: id, object_id: Number(id) }
                    const root = ((3n << 56n) | BigInt(id)).toString(),
                        combat = state.combat
                    combat.enemyActivations[root] = {
                        active: true,
                        generation: combat.nextEnemyGeneration++,
                        packIds: [1],
                        scopeKey: `runtime:1:world:100:${root}`,
                        activatedAtMs: '0',
                        sourceKind,
                    }
                    if (mixed) state.legacy.n++
                },
                { local: true, managedRows: true, observation },
            )
        write('1')
        assert.equal(calls, 1)
        assert.equal(narrow, 1, 'first full callback must be eligible without an observation stamp')
        assert.equal(fullCalls, entryPacks, 'supported admission must not construct a complete snapshot')
        write('2', true)
        assert.equal(narrow, 1, 'a changed unrelated domain requires the complete snapshot')
        assert.equal(store.load(1).state.legacy.n, 2)
        const before = store.load(1)
        store.db.exec(
            "CREATE TRIGGER reject_first_aoi BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject first aoi'); END",
        )
        try {
            assert.throws(() => write('3'), /reject first aoi/)
            assert.deepEqual(store.load(1), before)
        } finally {
            store.db.exec('DROP TRIGGER reject_first_aoi')
        }
        write('3')
        assert.equal(calls, 4)
        assert.equal(store.load(1).state.combat.nextEnemyGeneration, 4)
        assert.deepEqual(Object.keys(store.load(1).state.worldObjectAoi.agents), ['1', '2', '3'])
        assert.equal(store.load(1).state.legacy.n, 2)
        const beforeUnsupported = fullCalls
        write('4', false, 'explicit')
        assert.equal(fullCalls, beforeUnsupported + 1, 'other admission models retain the complete snapshot')
        assert.equal(store.load(1).state.combat.nextEnemyGeneration, 5)
    } finally {
        CombatLayout.prototype.packPresence = pack
        CombatLayout.prototype.pack = full
        store.close()
    }
})

test('scene publication keeps local combat histories lazy and edits only its private runtime', () => {
    const base = {
        world: { map_id: 100 },
        combat: {
            map_id: 100,
            runtimeEpoch: 1,
            runtimeActivatedAtMs: '0',
            bullets: { stale: { updated_at: 0 } },
            entities: {},
            enemyTerminals: {},
            enemyActivations: {},
            enemyAlivePending: {},
        },
    }
    Object.defineProperty(base.combat, 'unrelatedHistory', {
        enumerable: true,
        get() {
            throw Error('unrelated history opened')
        },
    })
    const { state } = queryDraft(base, true, true),
        combat = state.combat,
        context = {
            state,
            tables: {},
            now: 1800000000,
            push() {
                throw Error('unexpected packet')
            },
        }
    assert(isQueryDraft(combat))
    assert.equal(publishCombatEnemyActivations(context), 0)
    assert.equal(replayCombatEnemyTerminals(context), 0)
    assert.equal(state.combat, combat)
    assert(Object.getOwnPropertyDescriptor(combat, 'unrelatedHistory').get)
    assert.deepEqual(combat.bullets, {})
    assert.deepEqual(base.combat.bullets, { stale: { updated_at: 0 } })
})

test('local scene drafts can retain synchronous durable commits and file rollback', async () => {
    const temp = path.resolve(os.tmpdir()),
        directory = fs.mkdtempSync(path.join(temp, 'scene-first-sync-')),
        file = path.join(directory, 'isolated.sqlite'),
        store = new Store(file, { layoutVersion: 5 }),
        options = { local: true, managedRows: true, commitOwner: () => true, asyncCommit: false }
    try {
        store.login('scene-sync', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            legacy: { preserved: true },
        }))
        store.setOnline(1, true, 'scene-sync')
        const write = (time) =>
            store.transact(
                1,
                9151,
                (state) => {
                    state.world.map_load_finished = { map_id: 100, time }
                    return 'committed'
                },
                options,
            )
        assert.equal(write(1), 'committed', 'must finish durable publication synchronously')
        const before = store.load(1)
        store.db.exec(
            "CREATE TRIGGER reject_sync_scene BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject sync scene'); END",
        )
        try {
            assert.throws(() => write(2), /reject sync scene/)
            assert.deepEqual(store.load(1), before)
        } finally {
            store.db.exec('DROP TRIGGER reject_sync_scene')
        }
        await store.closeAsync()
        const reopened = new Store(file)
        try {
            assert.equal(reopened.load(1).state.world.map_load_finished.time, 1)
            assert.deepEqual(reopened.load(1).state.legacy, { preserved: true })
        } finally {
            reopened.close()
        }
    } finally {
        if (store.db.open) await store.closeAsync()
        assert.equal(path.dirname(path.resolve(directory)), temp)
        assert(path.basename(directory).startsWith('scene-first-sync-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('9151 private local draft matches full processing and rolls back failed commits', () => {
    const tables = new Tables(config.tables),
        base = seedPlayer(tables, 1, 'scene-first-cow'),
        stores = [],
        states = [],
        packets = []
    let now = 1800000000
    try {
        for (const local of [false, true]) {
            const store = new Store(':memory:', { layoutVersion: 5 }),
                protocol = new Protocol(config.base),
                game = new Game(protocol, store, tables, {
                    clock: () => now,
                    arenaClockMs: () => now * 1000,
                    rng: (min, max) => (max === undefined ? 0 : min),
                    productionWorkPolicy: config.productionWorkPolicy,
                }),
                session = { token: 'scene-first-cow' }
            stores.push(store)
            store.login('scene-first-cow', () => structuredClone(base))
            const transact = store.transact.bind(store)
            if (!local)
                store.transact = (id, message, fn, options) =>
                    transact(id, message, fn, message === 9151 ? { ...options, local: false } : options)
            let seq = 1
            const call = (name, value = {}) => {
                const entry = protocol.byName.get('CSProto' + name)
                return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, value) })
            }
            call('EnterGame', { open_id: 'scene-first-cow' })
            store.setOnline(session.id, true, session.token)
            const before = store.load(session.id)
            store.db.exec(
                "CREATE TRIGGER reject_first_scene BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject scene'); END",
            )
            try {
                assert.throws(() => call('MapLoadFinish'), /reject scene/)
                assert.deepEqual(store.load(session.id), before)
            } finally {
                store.db.exec('DROP TRIGGER reject_first_scene')
            }
            packets.push(call('MapLoadFinish').map(({ id, payload }) => [id, payload.toString('base64')]))
            const state = store.load(session.id).state
            assert.equal(state.world.map_load_finished.time, now)
            assert.equal(state.world.map_id, before.state.world.map_id)
            assert(!packets.at(-1).some(([id]) => id === 9151), 'notification must not acquire an ACK')
            states.push(state)
        }
        assert.deepEqual(packets[1], packets[0])
        assert.deepEqual(states[1], states[0])
    } finally {
        for (const store of stores) store.close()
    }
})

test('automatic acceptance indexes retain table order, duplicates and current completion state', () => {
    const source = new Tables(config.tables),
        ids = [106001, 106010, 106012],
        rows = ids.map((id) => ({ ...source.find('task', id), autoAccept: 1, canRepeat: 0, unlockcondition: '' })),
        tables = Object.create(source)
    tables.get = (name) =>
        name === 'task' ? [rows[0], rows[0], rows[1], rows[2]] : name === 'task_trigger' ? [] : source.get(name)
    tables.find = (name, id) =>
        name === 'task' ? (rows.find((row) => row.id === Number(id)) ?? source.find(name, id)) : source.find(name, id)
    const state = seedPlayer(source, 1, 'task-membership')
    state.tasks = [{ task_id: 106010, nodes: [], finish_nodes: [], reward_nodes: [] }]
    state.taskRecords = [
        { task_id: 106012, count: 0 },
        { task_id: 106012, count: 1 },
    ]
    assert.deepEqual(unlockAutomaticTasks(tables, state, 1800000000), [106001])
    assert.equal(state.tasks.filter((task) => task.task_id === 106001).length, 1)
    assert.deepEqual(unlockAutomaticTasks(tables, state, 1800000001), [])
    state.tasks = []
    assert.deepEqual(unlockAutomaticTasks(tables, state, 1800000002), [106001, 106010])
    assert(!state.tasks.some((task) => task.task_id === 106012), 'positive duplicate still proves completion')
})
