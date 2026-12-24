import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { hitSpFixture } from './combat-hit-sp-fixture.js'
import { savedRow } from './helpers/committed-player.js'

// Tests that count JSON reloads name the old layout: only it reloads whole JSON.
const deferred = { defer: true }
function countReads(store) {
    const get = store.playerById.get
    let reads = 0
    store.playerById.get = function (...args) {
        reads++
        return get.apply(this, args)
    }
    return () => reads
}

test('first 10705 after flush avoids a player reload, including a failed notification and retry', () => {
    const f = hitSpFixture('flushed-combat-retry', { storage: { layoutVersion: 4 } }),
        { store, protocol, account } = f,
        encode = protocol.encode,
        disk = () => savedRow(store, account)
    try {
        const { request } = f.hit({ free: true })
        store.flushPending()
        const saved = disk(),
            before = JSON.parse(saved.state),
            reads = countReads(store)
        request.uint64_dic[2] = '19002'
        request.battle_info[0].element_info.buff.source_behavior_id = '9837213638'
        request.battle_info.at(-1).hurt_info.dmg_inc_id = 2
        protocol.encode = function (type, ...args) {
            if (type === protocol.byId.get(10797).rsp) throw Error('post-flush-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', request), /post-flush-codec/)
        assert(!store.pending.has(account))
        assert.deepEqual(disk(), saved)
        protocol.encode = encode
        f.call('BattleInfoReduce', request)
        const next = store.pending.get(account)
        assert.equal(reads(), 0)
        assert.equal(next.revision, saved.revision)
        assert.equal(next.state.combat.entities[f.targets[0]].hp, before.combat.entities[f.targets[0]].hp - 1)
        assert.equal(Object.keys(next.state.combat.serverBreakHurtReceipts).length, 2)
        store.flushPending()
        assert.equal(disk().revision, saved.revision + 1)
        const expected = JSON.parse(JSON.stringify(next.state))
        assert.deepEqual(JSON.parse(JSON.stringify(f.state())), expected)
        assert(Object.keys(expected.combat.breakDamageElements).length > 0)
        delete expected.combat.breakDamageElements
        assert.deepEqual(JSON.parse(disk().state), expected)
    } finally {
        protocol.encode = encode
        f.close()
    }
})

test('flushed JSON is isolated, rolls back as a batch and expires on direct, related and forced saves', () => {
    const store = new Store(':memory:', { layoutVersion: 4 }),
        ids = ['a', 'b'].map((name) => store.login(name, () => ({ n: 0 })).id),
        [a, b] = ids,
        read = (id) => store.read(id, (s) => s.n),
        put = (id) =>
            store.transact(
                id,
                1,
                (s) => {
                    s.n++
                },
                deferred,
            )
    try {
        for (const id of ids) put(id)
        const original = store.pending.get(a)
        original.state.omitted = undefined
        store.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE UPDATE ON players WHEN OLD.account_id=${b}
            BEGIN SELECT RAISE(ABORT, 'flush-failed'); END`)
        assert.throws(() => store.flushPending(), /flush-failed/)
        assert.equal(store.pending.get(a), original)
        assert.equal(store.pending.size, 2)
        assert.equal(JSON.parse(store.playerById.get(a).state).n, 0)
        store.db.exec('DROP TRIGGER fail_second')
        store.flushPending()
        original.state.n = 99
        const reads = countReads(store)
        assert.deepEqual(
            store.read(a, (s) => s),
            { n: 1 },
        )
        assert.equal(read(b), 1)
        assert.equal(reads(), 0)
        const edit = () =>
            store.transact(a, 2, (s, tx) => {
                s.n = 2
                tx.editPlayer(b).n = 3
            })
        assert.throws(
            () =>
                store.withCommitHook(
                    a,
                    () => {
                        throw Error('audit-failed')
                    },
                    edit,
                ),
            /audit-failed/,
        )
        const afterFailure = reads()
        assert.deepEqual(ids.map(read), [1, 1])
        assert.equal(reads(), afterFailure)
        edit()
        assert.deepEqual(ids.map(read), [2, 3])
        put(a)
        store.flushPending()
        store.transact(
            a,
            3,
            (s) => {
                s.n = 4
            },
            { defer: true, persistWhen: () => true },
        )
        assert.equal(read(a), 4)
    } finally {
        store.close()
    }
})

test('flush retention is bounded by batch, player count and JSON length', () => {
    const store = new Store(':memory:')
    try {
        const ids = Array.from({ length: 10 }, (_, i) => store.login('bounded-' + i, () => ({ i })).id)
        for (const [i, id] of ids.entries())
            store.transact(
                id,
                1,
                (s) => {
                    if (!i) s.large = 'x'.repeat(8 * 1024 * 1024)
                },
                deferred,
            )
        store.flushPending()
        const reads = countReads(store)
        for (const [i, id] of ids.entries())
            assert.equal(
                store.read(id, (s) => s.i),
                i,
            )
        assert.equal(reads(), 2, 'one oversized and one excess profile use the database')
        store.flushPending()
        store.read(ids[1], (s) => s.i)
        assert.equal(reads(), 3, 'an idle flush releases the previous batch')
    } finally {
        store.close()
    }
})

test('large committed snapshots share a batch budget and a skipped row leaves room for smaller profiles', () => {
    const store = new Store(':memory:', { layoutVersion: 4 })
    try {
        const ids = [5, 4, 2].map((size) => {
            const { id } = store.login('large-' + size, () => ({ size }))
            store.transact(
                id,
                1,
                (s) => {
                    s.payload = '星'.repeat(size * 1024 * 1024)
                },
                deferred,
            )
            return id
        })
        store.flushPending()
        const reads = countReads(store)
        for (const [i, id] of ids.entries()) {
            store.transact(
                id,
                2,
                (s) => {
                    assert.equal(s.payload.length, s.size * 1024 * 1024)
                    assert.equal(s.payload.at(-1), '星')
                    delete s.payload
                },
                deferred,
            )
            assert.equal(reads(), [0, 1, 1][i])
            assert.equal(store.pending.get(id).revision, 1)
        }
    } finally {
        store.close()
    }
})

test('direct commits retain only the committed JSON and revision until the next draft', () => {
    const store = new Store(':memory:')
    try {
        const id = store.login('direct-cache', () => ({ n: 0 })).id
        const draft = store.transact(id, 1, (s) => {
            s.n = 1
            return s
        })
        draft.n = 99
        const reads = countReads(store)
        assert.equal(
            store.read(id, (s) => s.n),
            1,
        )
        assert.equal(reads(), 0)
        assert.throws(
            () =>
                store.transact(id, 2, (s) => {
                    s.n = 2
                    throw Error('rollback')
                }),
            /rollback/,
        )
        const afterFailure = reads()
        store.transact(
            id,
            3,
            (s) => {
                s.n++
            },
            deferred,
        )
        assert.equal(reads(), afterFailure)
        assert.equal(store.pending.get(id).revision, 1)
        assert.equal(store.pending.get(id).state.n, 2)
        store.flushPending()
        store.transact(id, 4, (s) => {
            s.n = 3
        })
        const before = reads()
        store.transact(
            id,
            5,
            (s) => {
                s.n++
            },
            deferred,
        )
        assert.equal(reads(), before)
        assert.equal(store.pending.get(id).revision, 3)
        assert.equal(store.pending.get(id).state.n, 4)
    } finally {
        store.close()
    }
})

test('forced deferred save publishes only a committed, bounded snapshot', () => {
    const store = new Store(':memory:', { layoutVersion: 4 })
    try {
        const id = store.login('forced-cache', () => ({ n: 0 })).id
        const force = { defer: true, persistWhen: () => true }
        const put = (options) =>
            store.transact(
                id,
                1,
                (s) => {
                    s.n++
                    return s
                },
                options,
            )
        put(deferred)
        const pending = store.pending.get(id)
        store.db.exec(
            "CREATE TEMP TRIGGER fail_log BEFORE INSERT ON request_log BEGIN SELECT RAISE(ABORT,'forced-failure'); END",
        )
        assert.throws(() => put(force), /forced-failure/)
        assert.equal(store.pending.get(id), pending)
        assert.equal(pending.state.n, 1)
        assert.equal(store.playerById.get(id).revision, 0)
        store.db.exec('DROP TRIGGER fail_log')
        const draft = put(force)
        draft.n = 99
        const reads = countReads(store)
        assert.equal(put(force).n, 3)
        assert.equal(put(deferred).n, 4)
        assert.equal(store.pending.get(id).revision, 2)
        assert.equal(reads(), 0)
        store.transact(
            id,
            2,
            (s) => {
                s.large = 'x'.repeat(8 * 1024 * 1024)
            },
            force,
        )
        assert.equal(
            store.read(id, (s) => s.n),
            4,
        )
        assert.equal(reads(), 1)
    } finally {
        store.close()
    }
})
