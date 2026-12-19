import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { committedPlayer } from './helpers/committed-player.js'

test('online v5 packing preserves own header data, live prototypes and rollback across private projections', () => {
    const store = new Store(':memory:', { layoutVersion: 5 }),
        options = { local: true, managedRows: true, commitOwner: () => true, asyncCommit: false },
        seed = {
            player: { basic_info: { id: 1 } },
            world: { map_id: 100, pos: { x: 1, y: 2, z: 3 } },
            combat: { map_id: 100, entities: {}, heroHp: {}, skills: {} },
            unknown: { value: 1 },
            constructor: { data: 'ordinary header field' },
        }
    Object.defineProperty(seed, '__proto__', {
        value: { saved: 'own data' },
        enumerable: true,
        writable: true,
        configurable: true,
    })
    try {
        store.login('pack-header-current', () => seed)
        store.setOnline(1, true, 'header-owner')
        const first = store.load(1).state,
            prototype = Object.getPrototypeOf(first)
        const update = (value) =>
            store.transact(
                1,
                9950,
                (state) => {
                    state.unknown.value = value
                    state.combat.skills.known = { skill_id: 1 }
                },
                options,
            )
        update(2)
        const live = store.load(1).state,
            disk = committedPlayer(store, 1)
        for (const state of [live, disk.persisted]) {
            assert(Object.hasOwn(state, '__proto__'))
            assert.deepEqual(state.__proto__, { saved: 'own data' })
            assert.deepEqual(state.constructor, { data: 'ordinary header field' })
            assert.equal(state.unknown.value, 2)
            assert.deepEqual(state.combat.skills.known, { skill_id: 1 })
        }
        assert.equal(Object.getPrototypeOf(live), prototype, 'the persistence-only header is not the live state')
        assert.equal({}.saved, undefined)
        assert.equal(seed.unknown.value, 1, 'the factory input remains isolated')
        const before = structuredClone(live),
            beforeDisk = committedPlayer(store, 1)
        store.db.exec(
            "CREATE TEMP TRIGGER deny_header BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'header rollback');END",
        )
        assert.throws(() => update(3), /header rollback/)
        assert.deepEqual(store.load(1).state, before)
        assert.deepEqual(committedPlayer(store, 1), beforeDisk)
        store.db.exec('DROP TRIGGER deny_header')
        update(3)
        assert.equal(committedPlayer(store, 1).persisted.unknown.value, 3)
        assert.equal(Object.getPrototypeOf(store.load(1).state), prototype)
        const beforePrefix = committedPlayer(store, 1)
        store.transact(
            1,
            9950,
            (state) => {
                state.unknown.value = 4
            },
            { ...options, defer: true, logDeferred: true },
        )
        assert(store.pending.has(1))
        assert.equal(store.load(1).state.unknown.value, 4)
        assert.deepEqual(committedPlayer(store, 1), beforePrefix)
        store.db.exec(
            "CREATE TEMP TRIGGER deny_prefix BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'prefix rollback');END",
        )
        assert.throws(() => update(5), /prefix rollback/)
        assert.equal(store.load(1).state.unknown.value, 4, 'failure keeps the already acknowledged prefix')
        assert.deepEqual(committedPlayer(store, 1), beforePrefix)
        store.db.exec('DROP TRIGGER deny_prefix')
        update(5)
        assert(!store.pending.has(1))
        assert.equal(committedPlayer(store, 1).persisted.unknown.value, 5)
        assert.equal(Object.getPrototypeOf(store.load(1).state), prototype)
    } finally {
        store.close()
    }
})
