import {
    acceptAchievementSources,
    markAchievementSource,
    forkAchievementSources,
    pendingAchievementSources,
} from '../src/dirty-rows.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { achievementFixture } from './achievement-fixture.js'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'
import { Game } from '../src/game.js'
import { createEquipmentCommand } from '../src/equipment-command.js'
import { storedPlayer } from './stored-player-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'

test('live file-backed visibility stays deferred and a rejected scene commit retains the full prefix', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-scene-rows-')),
        f = achievementFixture('scene-row-file', path.join(dir, 'copy.sqlite'), { storeOptions: { layoutVersion: 5 } })
    const originalWrites = CombatLayout.prototype.packRequestWrites
    try {
        f.game.equipmentCommand = createEquipmentCommand(f.game)
        f.store.setOnline(f.session.id, true, f.session.token)
        f.game.arenaClockMs = () => 1800000000000
        let seq = 600
        const call = (name, value = {}) => {
            const entry = f.protocol.byName.get('CSProto' + name)
            return f.game.dispatch(
                f.session,
                {
                    id: entry.id,
                    seq: seq++,
                    payload: entry.req ? f.protocol.encode(entry.req, value) : Buffer.alloc(0),
                },
                () => true,
            )
        }
        f.store.transact(f.session.id, 0, (state) => {
            const manager = state.player.group_mgrs.find((row) => row.type === 1)
            manager.groups.find((row) => row.id === manager.cur_group).control = state.player.heros_info.heros[0].guid
        })
        await call('MapLoadFinish')
        await call('GamePause', { operate: true, game_time: '0' }, 509)
        await call('GamePause', { operate: false, game_time: '0' }, 510)
        assert.equal(f.session.lastRequestWorkStats.path, 'scene')
        // Finish the entry transition before exercising the pure-movement adapter.
        const entered = f.state(),
            enteringManager = entered.player.group_mgrs.find((row) => row.type === 1)
        await call('StateUpdate', {
            move_msg: {
                map_id: entered.world.map_id,
                move: [
                    {
                        uuid: enteringManager.groups.find((row) => row.id === enteringManager.cur_group).control,
                        info: {
                            pos: entered.world.pos,
                            angle: entered.world.angle,
                            timestamp: '1800000000500',
                            is_ground: 1,
                        },
                    },
                ],
            },
        })
        f.store.flushPending()
        // The first move ended a real scene transition. Consume that mixed
        // generation through the ordinary observer before testing pure moves.
        await call('MapLoadFinish')
        const revision = f.store.playerById.get(f.session.id).revision
        await call('TryDeleteWorldObj', { u64s: [((3n << 56n) | 4500037n).toString()] })
        assert.equal(f.session.lastRequestWorkStats.path, 'presence')
        assert.equal(f.session.lastRequestWorkStats.deferred, true)
        assert.equal(f.store.playerById.get(f.session.id).revision, revision)
        const rowPrefix = f.store.pending.get(f.session.id)
        assert(rowPrefix.requestWrites instanceof Map)
        const pose = rowPrefix.state.world,
            manager = rowPrefix.state.player.group_mgrs.find((row) => row.type === 1),
            hero = manager.groups.find((row) => row.id === manager.cur_group).control
        await call('StateUpdate', {
            move_msg: {
                map_id: pose.map_id,
                move: [
                    {
                        uuid: hero,
                        info: {
                            pos: { ...pose.pos, x: pose.pos.x + 1 },
                            angle: pose.angle,
                            timestamp: '1800000001000',
                            is_ground: 1,
                        },
                    },
                ],
            },
        })
        const prefix = f.store.pending.get(f.session.id),
            before = f.state(),
            cache = f.session.syncCache
        assert(prefix?.state)
        assert(prefix.requestWrites instanceof Map, 'pure movement must retain the prior typed write journal')
        for (const [source, keys] of rowPrefix.requestWrites)
            for (const key of keys) assert(prefix.requestWrites.get(source)?.has(key))
        let sparseFlushes = 0
        CombatLayout.prototype.packRequestWrites = function (...args) {
            sparseFlushes++
            return originalWrites.apply(this, args)
        }
        assert.equal(prefix.scene, undefined, 'deferred publication must not prepare a storage projection')
        f.store.db.exec(
            "CREATE TRIGGER reject_scene_prefix BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'scene-prefix-rejected'); END",
        )
        try {
            await assert.rejects(
                Promise.resolve().then(() => call('MapLoadFinish')),
                /scene-prefix-rejected/,
            )
            assert.equal(f.store.pending.get(f.session.id), prefix)
            assert.deepEqual(f.state(), before)
            assert.equal(f.session.syncCache, cache)
        } finally {
            f.store.db.exec('DROP TRIGGER reject_scene_prefix')
        }
        try {
            await call('MapLoadFinish')
            assert(
                sparseFlushes > 0,
                'forced commits must consume the sparse journal rather than reproject the whole save',
            )
        } finally {
            CombatLayout.prototype.packRequestWrites = originalWrites
        }
        assert(!f.store.pending.has(f.session.id))
        assert.equal(f.store.playerById.get(f.session.id).revision, revision + 1)
        assert.deepEqual(
            f.store.db
                .prepare('SELECT message_id FROM request_log WHERE account_id=? ORDER BY id DESC LIMIT 2')
                .pluck()
                .all(f.session.id),
            [9151, 11237],
        )
    } finally {
        CombatLayout.prototype.packRequestWrites = originalWrites
        await f.store.closeAsync()
        assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()))
        assert(path.basename(dir).startsWith('lurukaps-scene-rows-'))
        for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file))
        fs.rmdirSync(dir)
    }
})

test('initial scene completion and world leases match the original handler state and ordered wire stream', async () => {
    const f = achievementFixture('scene-row-initial', ':memory:', { storeOptions: { layoutVersion: 5 } }),
        oldStore = new Store(':memory:', { layoutVersion: 5 }),
        oldGame = new Game(f.protocol, oldStore, f.tables, { clock: f.game.clock }),
        oldSession = { ...f.session }
    oldStore.login(f.session.openId, () => f.state())
    oldGame.sceneKernel = false
    f.game.equipmentCommand = createEquipmentCommand(f.game)
    f.store.setOnline(f.session.id, true, f.session.token)
    oldStore.setOnline(oldSession.id, true, oldSession.token)
    f.game.arenaClockMs = oldGame.arenaClockMs = () => 1800000000000
    const stateData = (state) => {
        state = structuredClone(state)
        if (state.journey) delete state.journey.observedSources
        return state
    }
    const call = async (name, value = {}, seq = 500) => {
        const entry = f.protocol.byName.get('CSProto' + name),
            frame = {
                id: entry.id,
                seq,
                pushSeq: 0,
                payload: entry.req ? f.protocol.encode(entry.req, value) : Buffer.alloc(0),
            },
            actual = await f.game.dispatch(f.session, frame),
            expected = await oldGame.dispatch(oldSession, frame)
        assert.equal(
            f.session.lastRequestWorkStats.path,
            ['MapLoadFinish', 'GamePause'].includes(name) ? 'scene' : 'presence',
            'must enter the actual kernel route',
        )
        assert.deepEqual(actual, expected, 'wire order and payload: ' + name)
        assert.deepEqual(stateData(f.state()), stateData(oldStore.load(oldSession.id).state), 'state: ' + name)
    }
    try {
        const before = f.state(),
            cache = f.session.syncCache,
            projections = f.session.requestProjections,
            entry = f.protocol.byName.get('CSProtoMapLoadFinish')
        f.store.db.exec(
            "CREATE TRIGGER reject_kernel_scene BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'scene-kernel-rejected'); END",
        )
        try {
            assert.throws(
                () => f.game.dispatch(f.session, { id: entry.id, seq: 499, payload: Buffer.alloc(0) }),
                /scene-kernel-rejected/,
            )
            assert.deepEqual(f.state(), before)
            assert.equal(f.session.syncCache, cache)
            assert.equal(f.session.requestProjections, projections)
        } finally {
            f.store.db.exec('DROP TRIGGER reject_kernel_scene')
        }
        await call('MapLoadFinish')
        await call('TryDeleteWorldObj', { u64s: [((3n << 56n) | 4500037n).toString()] }, 501)
        await call('MapLoadFinish', {}, 502)
        // Establish the same legitimate post-tutorial test scene on both
        // sides; no HP, kills or lease receipts are injected.
        f.game.rng = oldGame.rng = () => 0
        for (const store of [f.store, oldStore])
            store.transact(f.session.id, 0, (state) => qualifyCurrentCombatWorld(f.tables, state))
        f.game.sceneKernel = false
        const loaded = f.protocol.byName.get('CSProtoMapLoadFinish'),
            warm = { id: loaded.id, seq: 503, pushSeq: 0, payload: Buffer.alloc(0) }
        assert.deepEqual(await f.game.dispatch(f.session, warm), await oldGame.dispatch(oldSession, warm))
        f.game.sceneKernel = true
        const { ids, definitions } = currentFixedGroup(f.tables, f.state(), { minSlots: 2 })
        const prior = f.state(),
            sent = f.session.syncCache,
            create = f.protocol.byName.get('CSProtoTryCreateWorldObj')
        f.store.db.exec(
            "CREATE TRIGGER reject_kernel_presence BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'presence-kernel-rejected'); END",
        )
        try {
            assert.throws(
                () =>
                    f.game.dispatch(f.session, {
                        id: create.id,
                        seq: 504,
                        payload: f.protocol.encode(create.req, { objs: ids }),
                    }),
                /presence-kernel-rejected/,
            )
            assert.deepEqual(f.state(), prior)
            assert.equal(f.session.syncCache, sent)
        } finally {
            f.store.db.exec('DROP TRIGGER reject_kernel_presence')
        }
        await call('TryCreateWorldObj', { objs: ids }, 504)
        const remaining = definitions[0].max_hp - 1
        for (const store of [f.store, oldStore])
            store.transact(f.session.id, 0, (state) => {
                state.combat.entities = {
                    ...state.combat.entities,
                    [ids[0]]: {
                        ...definitions[0],
                        uuid: ids[0],
                        hp: remaining,
                        sp: 0,
                        alive_state: 0,
                        updated_at: 1800000000,
                    },
                }
            })
        f.game.sceneKernel = false
        assert.deepEqual(
            await f.game.dispatch(f.session, { ...warm, seq: 507 }),
            await oldGame.dispatch(oldSession, { ...warm, seq: 507 }),
        )
        f.game.sceneKernel = true
        await call('TryDeleteWorldObj', { u64s: ids }, 505)
        await call('TryCreateWorldObj', { objs: ids }, 506)
        assert.equal(f.state().combat.entities[ids[0]].hp, remaining, 'reentry must retain accepted partial HP')
        const gate = Promise.withResolvers(),
            handler = f.game.handlers.get(loaded.id),
            clock = f.game.clock
        let blocked = true,
            called = 0,
            tick = 1800000000
        f.game.clock = () => tick
        Object.defineProperty(f.store, 'activeFlush', {
            configurable: true,
            get: () => (blocked ? gate.promise : undefined),
        })
        f.game.handlers.set(loaded.id, (...args) => {
            called++
            return handler(...args)
        })
        try {
            const pending = f.game.dispatch(f.session, { ...warm, seq: 508 }, () => true)
            assert.equal(typeof pending.then, 'function')
            assert.equal(called, 0)
            assert(Array.isArray(f.call('Ping', { client_ts: '5' })), 'ping must bypass the blocked owner route')
            tick++
            blocked = false
            gate.resolve()
            await pending
            assert.equal(called, 1)
            assert.equal(
                f.state().world.map_load_finished.time,
                1800000000,
                'retain the original accepted command clock',
            )
        } finally {
            blocked = false
            gate.resolve()
            delete f.store.activeFlush
            f.game.handlers.set(loaded.id, handler)
            f.game.clock = clock
        }
    } finally {
        f.store.close()
        oldStore.close()
    }
})

test('real movement retains the owner lane, reuses native Store isolation and keeps encoding failures private', async () => {
    const f = achievementFixture('scene-row-movement', ':memory:', { storeOptions: { layoutVersion: 5 } }),
        oldStore = new Store(':memory:', { layoutVersion: 5 }),
        oldGame = new Game(f.protocol, oldStore, f.tables, { clock: f.game.clock }),
        initial = f.state()
    const manager = initial.player.group_mgrs.find((g) => g.type === 1),
        group = manager.groups.find((g) => g.id === manager.cur_group),
        hero = initial.player.heros_info.heros[0].guid
    group.control = hero
    f.store.transact(f.session.id, 0, (state) => {
        state.player.group_mgrs = initial.player.group_mgrs
    })
    oldStore.login(f.session.openId, () => f.state())
    oldGame.sceneKernel = false
    const oldSession = { ...f.session },
        entry = f.protocol.byName.get('CSProtoStateUpdate')
    f.store.setOnline(f.session.id, true, f.session.token)
    oldStore.setOnline(oldSession.id, true, oldSession.token)
    f.game.arenaClockMs = oldGame.arenaClockMs = () => 1800000000000
    f.game.equipmentCommand = createEquipmentCommand(f.game)
    const nativeTransaction = f.store.transact
    let nativeCalls = 0
    f.store.transact = function (...args) {
        if (args[1] === entry.id) {
            nativeCalls++
            assert.equal(f.game.requests.owners, 1, 'native Store execution must retain the public owner lane')
        }
        return nativeTransaction.apply(this, args)
    }
    f.game.requests.transact = () => assert.fail('native movement must not add another command shell')
    f.game.requests.execute = () => assert.fail('movement must not allocate a second row work unit')
    const packet = (x, seq) => ({
        id: entry.id,
        seq,
        pushSeq: 0,
        payload: f.protocol.encode(entry.req, {
            move_msg: {
                map_id: initial.world.map_id,
                move: [
                    {
                        uuid: hero,
                        info: {
                            pos: { x, y: 0, z: 20 },
                            angle: 100,
                            timestamp: String(1800000000000 + seq),
                            is_ground: 1,
                        },
                    },
                ],
            },
        }),
    })
    try {
        // A real level change is still awaiting its ordinary observer.
        // Movement must propagate that source without claiming it was checked.
        for (const store of [f.store, oldStore])
            store.transact(
                f.session.id,
                0,
                (state) => {
                    state.player.basic_info.lv++
                    acceptAchievementSources(state, f.tables, 1800000000, new Map())
                    markAchievementSource(state, 'level')
                },
                {
                    defer: true,
                    fork: (base) =>
                        forkAchievementSources(
                            base,
                            { ...base, player: { ...base.player, basic_info: { ...base.player.basic_info } } },
                            true,
                        ),
                },
            )
        for (let i = 0; i < 3; i++) {
            const frame = packet(10 + i, 100 + i),
                actual = await f.game.dispatch(f.session, frame),
                expected = await oldGame.dispatch(oldSession, frame)
            assert.deepEqual(actual, expected)
            assert.equal(f.session.lastRequestWorkStats.path, 'movement')
            assert.equal(f.session.lastRequestWorkStats.adapter, 'native')
            assert.deepEqual(f.state(), oldStore.load(oldSession.id).state)
        }
        for (const store of [f.store, oldStore])
            assert(
                pendingAchievementSources(
                    store.pending.get(f.session.id).state,
                    f.tables,
                    1800000000,
                    undefined,
                    true,
                )?.has('level'),
                'movement cannot acknowledge an unobserved level change',
            )
        assert.equal(f.state().world.pos.x, 12)
        assert.equal(nativeCalls, 3)
        assert.notEqual(storedPlayer(f.store, f.session.id).world.pos.x, 12)
        const prior = f.state(),
            pending = f.store.pending.get(f.session.id),
            encode = f.protocol.encode
        // Encode the inbound frame before installing the output failure.
        const frame = packet(99, 110)
        f.protocol.encode = function (name, ...args) {
            if (name === f.protocol.byName.get('CSProtoStateUpdateBC').rsp) throw Error('movement-codec-rejected')
            return encode.call(this, name, ...args)
        }
        try {
            assert.throws(() => f.game.dispatch(f.session, frame), /movement-codec-rejected/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), prior)
        assert.equal(f.store.pending.get(f.session.id), pending)
        f.store.flushPending()
        assert.equal(storedPlayer(f.store, f.session.id).world.pos.x, 12)
    } finally {
        f.store.close()
        oldStore.close()
    }
})
