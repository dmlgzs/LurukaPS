import test from 'node:test'
import assert from 'node:assert/strict'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import {
    acceptAchievementSources,
    forkAchievementSources,
    pendingAchievementSources,
    achievementSourcesDue,
} from '../src/dirty-rows.js'
import { notifyAchievements, observeAchievements } from '../src/achievements.js'
import { recordNoviceCounter } from '../src/novice-counters.js'
import { petModelFixture } from './pet-model-fixture.js'
import { Store } from '../src/store.js'

test('related-account writes invalidate only the committed peer lineage and outer rollback retains it', () => {
    const db = new Store(':memory:', { layoutVersion: 5 }),
        tables = {}
    try {
        for (const id of [1, 2]) {
            db.login('peer-' + id, () => ({
                player: { basic_info: { id } },
                world: { map_id: 100 },
                achievements: { entries: {} },
            }))
            db.setOnline(id, true, 'peer-' + id)
            db.transact(id, 0, (state) => acceptAchievementSources(state, tables, 100, new Map()), {
                managedRows: true,
                achievementSources: true,
            })
        }
        const baseline = () => db.read(2, (state) => pendingAchievementSources(state, tables, 100, new Map()))
        assert(baseline() instanceof Set)
        assert.throws(
            () =>
                db.transact(
                    1,
                    0,
                    (_, tx) => {
                        tx.editPlayer(2).sample = 1
                        throw Error('peer rollback')
                    },
                    { achievementSources: true },
                ),
            /peer rollback/,
        )
        assert(baseline() instanceof Set)
        db.transact(
            1,
            0,
            (_, tx) => {
                tx.editPlayer(2).sample = 1
            },
            { achievementSources: true },
        )
        assert.equal(baseline(), undefined)
        assert(
            db.read(2, (state) => achievementSourcesDue(state, tables, 100)),
            'invalidated peer must wake for a full check even without a new request',
        )
        assert(
            db.read(1, (state) => achievementSourcesDue(state, {}, 100)),
            'a new Tables instance invalidates the idle baseline',
        )
        assert.equal(db.load(2).state.sample, 1)
    } finally {
        db.close()
    }
})

test('ordinary write intents cover nested mutation, new and deleted roots without contaminating siblings', () => {
    const tables = {}
    const base = {
        player: { basic_info: { id: 1 } },
        achievements: { entries: {} },
        noviceCounters: { staminaSpent: 0 },
        home: { level: 1 },
    }
    acceptAchievementSources(base, tables, 100, new Map([['shop-clear', 200]]))
    const a = forkAchievementSources(base, structuredClone(base), true)
    const b = forkAchievementSources(base, structuredClone(base), true)
    const finish = watchAchievementWrites(a)
    try {
        recordNoviceCounter(a, 'staminaSpent', 1)
        a.specialMissProgress = {}
        delete a.home
        checkAchievementWrites(a)
        const dirty = pendingAchievementSources(a, tables, 100, new Map())
        for (const key of ['shared-counter', 'special-miss', 'home-state']) assert(dirty.has(key), key)
        assert(!pendingAchievementSources(b, tables, 100, new Map()).has('special-miss'))
        const retained = a.noviceCounters
        acceptAchievementSources(a, tables, 100, new Map())
        retained.staminaSpent++
        checkAchievementWrites(a)
        assert(
            pendingAchievementSources(a, tables, 100, new Map()).has('shared-counter'),
            'retained aliases can change after an earlier notification',
        )
        a.home = { level: 2 }
        finish()
        assert.equal(a.home.level, 2, 'cleanup preserves assignments')
    } finally {
        finish()
    }
    assert.equal(base.noviceCounters.staminaSpent, 0)
    assert.equal(b.noviceCounters.staminaSpent, 0)
    assert(achievementSourcesDue(b, tables, 200))
    assert(!achievementSourcesDue(b, tables, 199))
    assert.equal(pendingAchievementSources(b, {}, 100, new Map()), undefined)
    assert.equal(pendingAchievementSources(b, tables, 99, new Map()), undefined)
    b.player.basic_info.id = 2
    assert.equal(pendingAchievementSources(b, tables, 100, new Map()), undefined)
})

test('ordinary transactions match full observation, retain no-op tokens and discard failed response sources', () => {
    const layout = process.env.LURUKAPS_TEST_LAYOUT
    let f
    try {
        process.env.LURUKAPS_TEST_LAYOUT = '5'
        f = petModelFixture('ordinary-source-shadow')
    } finally {
        if (layout === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = layout
    }
    assert.equal(f.store.layoutVersion, 5)
    f.store.setOnline(f.session.id, true, 'ordinary-shadow')
    const run = (mutate, fail = false) => {
        const expected = f.state()
        mutate?.(expected)
        observeAchievements(f.tables, expected, 1800000000)
        return f.store.transact(
            f.session.id,
            9193,
            (state) => {
                mutate?.(state)
                notifyAchievements({
                    state,
                    tables: f.tables,
                    now: 1800000000,
                    pushBefore() {
                        if (fail) throw Error('codec failure')
                    },
                })
                assert.deepEqual(state.achievements, expected.achievements)
                if (fail) throw Error('codec failure')
            },
            { managedRows: true, skipUnchanged: true, achievementSources: true },
        )
    }
    try {
        run()
        const before = f.state()
        assert.throws(
            () =>
                run((s) => {
                    s.player.basic_info.lv = 99
                }, true),
            /codec failure/,
        )
        assert.deepEqual(f.state(), before)
        run((s) => {
            s.player.basic_info.lv = 2
        })
        run((s) => recordNoviceCounter(s, 'staminaSpent', 1))
        assert(
            f.store.read(f.session.id, (state) =>
                pendingAchievementSources(state, f.tables, 1800000000, new Map()),
            ) instanceof Set,
            'committed projection retains source lineage',
        )
        const token = f.store.readCacheToken(f.session.id)
        run()
        assert.equal(f.store.readCacheToken(f.session.id), token)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 3
        })
        run()
        assert.equal(f.state().player.basic_info.lv, 3)
    } finally {
        f.store.close()
    }
})

test('an ordinary idle tick observes a due achievement source and retains its checked generation', () => {
    const layout = process.env.LURUKAPS_TEST_LAYOUT
    let f
    try {
        process.env.LURUKAPS_TEST_LAYOUT = '5'
        f = petModelFixture('ordinary-deadline')
    } finally {
        if (layout === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = layout
    }
    f.store.setOnline(f.session.id, true, 'ordinary-deadline')
    try {
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                acceptAchievementSources(state, f.tables, 1800000000, new Map([['shop-clear', 1800000001]]))
            },
            { managedRows: true, achievementSources: true },
        )
        f.game.clock = () => 1800000001
        f.game.tick(f.session.id, f.session)
        // The first tick can legitimately create the daily-collection clock.
        f.store.transact(
            f.session.id,
            0,
            (state) => {
                acceptAchievementSources(state, f.tables, 1800000001, new Map([['shop-clear', 1800000001]]))
            },
            { managedRows: true, achievementSources: true },
        )
        const revision = f.store.playerById.get(f.session.id).revision
        f.game.tick(f.session.id, f.session)
        assert.equal(
            f.store.playerById.get(f.session.id).revision,
            revision,
            'an unchanged deadline check does not save',
        )
        f.store.read(f.session.id, (state) => {
            assert(pendingAchievementSources(state, f.tables, 1800000001, new Map()) instanceof Set)
            assert(!achievementSourcesDue(state, f.tables, 1800000001))
        })
    } finally {
        f.store.close()
    }
})
