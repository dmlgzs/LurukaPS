import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, seedPlayer } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { SystemUnlocks } from '../src/system-unlocks.js'
import { modelCommand } from './pet-model-fixture.js'

const cfg = configuration(),
    base = new Tables(cfg.tables),
    rows = base.get('system_unlock'),
    oldLeaf = 900004,
    added = 900001,
    opaque = 900003,
    tableVersion = (list) => {
        const t = new Tables(cfg.tables)
        t.cache.set('system_unlock', list)
        return t
    },
    leaf = (id, condition) => ({ ...rows[0], id, name: 'private migration fixture', unlockCondi: condition }),
    oldTables = () => tableVersion([...rows, leaf(oldLeaf, '')]),
    nextTables = (reintroduce = false) =>
        tableVersion([
            ...rows.map((row) => (row.id === 1 ? { ...row, unlockCondi: '2004#99999' } : row)),
            leaf(added, '2004#2'),
            leaf(opaque, '2004#99999'),
            ...(reintroduce ? [leaf(oldLeaf, '2004#99999')] : []),
        ])

test('valid prior source survives pre-entry, migrates on real login and keeps monotonic grants through retirement and reintroduction', () => {
    const protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        name = 'system-source-upgrade'
    let game = new Game(protocol, store, oldTables(), { clock: () => 1800000000, rng: () => 0 }),
        session = {},
        seq = 1
    const call = (name, request = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, { id: entry.id, seq: seq++, payload: protocol.encode(entry.req, request) })
        },
        state = () => store.load(session.id).state,
        decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
    try {
        store.login(name, (id, openId) => {
            const s = seedPlayer(game.tables, id, openId)
            ;(s.player.basic_info.lock_system ??= []).push(opaque)
            return s
        })
        call('EnterGame', { open_id: name })
        const original = structuredClone(state().systemUnlockProgress)
        assert(original.unlocked.includes(1) && original.unlocked.includes(oldLeaf))
        assert(original.opaqueLocked.includes(opaque))
        game = new Game(protocol, store, nextTables(), { clock: () => 1800000000, rng: () => 0 })
        session = {}
        call('Login', { open_id: name })
        const pre = call('SetLanguage', { u32: 2 })
        assert(!pre.some((p) => p.id === 10600))
        assert.deepEqual(
            state().systemUnlockProgress,
            original,
            'pre-entry language update does not prepare or publish the new directory',
        )
        const ticked = game.tick(session.id, session)
        assert(!ticked.some((p) => p.id === 10600))
        assert.deepEqual(state().systemUnlockProgress, original, 'pre-entry tick also defers directory migration')
        const before = structuredClone(state()),
            encode = protocol.encode.bind(protocol),
            loginType = protocol.byId.get(5001).rsp
        try {
            protocol.encode = (type, data) => {
                if (type === loginType) throw Error('source-migration-login-encode')
                return encode(type, data)
            }
            assert.throws(() => call('EnterGame', { open_id: name }), /source-migration-login-encode/)
            assert.deepEqual(state(), before)
        } finally {
            protocol.encode = encode
        }
        const entered = call('EnterGame', { open_id: name }),
            basic = decode(entered.find((p) => p.id === 5001)).data.basic_info,
            migrated = state().systemUnlockProgress
        assert.notEqual(migrated.sourceHash, original.sourceHash)
        assert(migrated.revision > original.revision)
        assert(migrated.unlocked.includes(1), 'a stricter new condition cannot revoke an already granted menu')
        assert(migrated.retiredUnlocked.includes(oldLeaf))
        assert(!migrated.unlocked.includes(added) && !migrated.unlocked.includes(opaque))
        assert(!migrated.opaqueLocked.includes(opaque), 'formerly opaque locked ID becomes a normal known closed node')
        assert(basic.lock_system.includes(added) && basic.lock_system.includes(opaque))
        assert(!migrated.unlocked.includes(4), 'normal formation progression is not opened early')
        assert(
            !entered.some((p) => p.id === 10600),
            'cold bitmap supplies migration without duplicate guide transitions',
        )
        const archived = Object.values(state().compatibilityDiagnostics.systemUnlockSources).find(
            (r) => r.progress.sourceHash === original.sourceHash,
        )
        assert.deepEqual(archived.progress, original)
        const opened = call('GMCommand', modelCommand('level', [2]))
            .filter((p) => p.id === 10600)
            .flatMap((p) => decode(p).unlock_id)
        assert(opened.includes(added))
        assert(!state().systemUnlockProgress.unlocked.includes(4))
        assert(
            !call('GMCommand', modelCommand('level', [2]))
                .filter((p) => p.id === 10600)
                .some((p) => decode(p).unlock_id.includes(added)),
        )
        game = new Game(protocol, store, nextTables(true), { clock: () => 1800000000, rng: () => 0 })
        session = {}
        call('EnterGame', { open_id: name })
        assert(
            state().systemUnlockProgress.unlocked.includes(oldLeaf),
            'reintroduced ID restores its previously granted status',
        )
        assert(!state().systemUnlockProgress.retiredUnlocked.includes(oldLeaf))
        assert(state().player.basic_info.lock_system.includes(opaque))
    } finally {
        store.close()
    }
})

test('legacy all-open policy carries new nodes but never erases an explicit formerly opaque lock', () => {
    const before = new SystemUnlocks(oldTables()),
        after = new SystemUnlocks(nextTables()),
        state = { player: { basic_info: { id: 1, lv: 1, lock_system: [opaque] } }, tasks: [], taskRecords: [] }
    before.prepare(state)
    assert.equal(state.systemUnlockProgress.observedSignature, 'all-open')
    after.prepare(state)
    assert(state.systemUnlockProgress.unlocked.includes(added))
    assert(!state.systemUnlockProgress.unlocked.includes(opaque))
    assert(state.player.basic_info.lock_system.includes(opaque))
    assert(state.systemUnlockProgress.retiredUnlocked.includes(oldLeaf))
})
