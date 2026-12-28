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
import { manageWorld, worldView, editWorld, putWorld, removeWorld, worldDelta } from '../src/world-object-draft.js'
import { managePets, petView, editPet } from '../src/roster-draft.js'
import { queryDraft, readDraftField } from '../src/query-draft.js'

test('local achievement checks leave read-only fields closed and observe retained writes and replacements', () => {
    const tables = {},
        base = {
            player: { basic_info: { id: 1 } },
            achievements: { lastAwardPoint: 0, entries: {} },
            taskEvents: { a: 1 },
            activities: { a: { score: 0 } },
        }
    acceptAchievementSources(base, tables, 10, new Map())
    const { state, borrowed } = queryDraft(base, true, true)
    forkAchievementSources(base, state, true)
    const finish = watchAchievementWrites(state, base, borrowed)
    try {
        assert.equal(readDraftField(state, 'activities'), base.activities)
        checkAchievementWrites(state)
        assert.deepEqual(pendingAchievementSources(state, tables, 11, new Map(), true), new Set())
        assert(borrowed('achievements') && borrowed('activities') && borrowed('taskEvents'))
        const retained = state.activities.a
        checkAchievementWrites(state)
        retained.score++
        delete state.taskEvents
        checkAchievementWrites(state)
        const dirty = pendingAchievementSources(state, tables, 11, new Map(), true)
        assert(dirty.has('cultivation') && dirty.has('completed-task-node'))
        acceptAchievementSources(state, tables, 11, new Map())
        state.taskEvents = { a: 1 }
        retained.score++
        checkAchievementWrites(state)
        assert(pendingAchievementSources(state, tables, 11, new Map(), true).has('cultivation'))
        assert.equal(base.activities.a.score, 0)
        assert.equal(base.taskEvents.a, 1)
    } finally {
        finish()
    }
})

test('ordinary reads and same-value writes stay clean, retained edits notify only matching sources', () => {
    const state = {
            player: { basic_info: { id: 1, lv: 1 } },
            achievements: { entries: {} },
            home: { level: 1 },
            tasks: [{ id: 1 }],
            noviceCounters: { staminaSpent: 0 },
            pets: Object.freeze([Object.freeze({ guid: '2', lv: 1 })]),
            worldObjects: Object.freeze({ a: Object.freeze({ active: true }) }),
        },
        tables = {}
    manageWorld(state, structuredClone)
    managePets(state, structuredClone)
    const accept = () => acceptAchievementSources(state, tables, 1, new Map())
    const read = () => {
        checkAchievementWrites(state)
        return pendingAchievementSources(state, tables, 1, new Map(), true)
    }
    accept()
    const finish = watchAchievementWrites(state)
    try {
        const hero = state.player.basic_info
        assert.equal(state.home.level, 1)
        assert.equal(state.tasks.length, 1)
        assert.equal(worldView(state).a.active, true)
        assert.equal(petView(state)[0].lv, 1)
        state.home = { level: 1 }
        assert.deepEqual(read(), new Set())
        const pet = editPet(state, '2')
        const record = editWorld(state, 'a')
        assert.deepEqual(read(), new Set())
        hero.lv = 2
        assert.deepEqual(read(), new Set(['level']))
        accept()
        assert.deepEqual(read(), new Set())
        pet.lv = 3
        assert(read().has('pet-roster'))
        accept()
        record.active = false
        assert(read().has('state-counter'))
        accept()
        assert.deepEqual(read(), new Set())
    } finally {
        finish()
    }
})

test('world checkpoints follow retained edits, reinsertion and a later unrestricted map without consuming the delta', () => {
    const tables = {},
        base = Object.freeze({ a: Object.freeze({ step: 0 }), b: Object.freeze({ step: 1 }) })
    const state = { player: { basic_info: { id: 1 } }, achievements: { entries: {} }, worldObjects: base }
    manageWorld(state, structuredClone)
    const finish = watchAchievementWrites(state)
    const accept = () => acceptAchievementSources(state, tables, 1, new Map())
    function inspect(expected) {
        checkAchievementWrites(state)
        const dirty = pendingAchievementSources(state, tables, 1, new Map(), true)
        assert.deepEqual(
            dirty,
            new Set(expected ? ['all-world-points', 'state-counter', 'world-collection-restore', 'pet-area'] : []),
        )
        accept()
    }
    accept()
    try {
        const retained = editWorld(state, 'a')
        putWorld(state, 'b', { step: 1 })
        inspect(false)
        retained.step++
        inspect(true)
        inspect(false)
        retained.step--
        inspect(true)
        removeWorld(state, 'b')
        putWorld(state, 'c', { step: 2 })
        inspect(true)
        assert.deepEqual([...worldDelta(base, worldView(state))], ['a', 'b', 'c'])
        putWorld(state, 'b', { step: 1 })
        removeWorld(state, 'c')
        inspect(true)
        const legacy = state.worldObjects
        inspect(false)
        legacy.b.step++
        inspect(true)
        state.worldObjects = {}
        inspect(true)
        inspect(false)
    } finally {
        finish()
    }
})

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

test('committed v5 entry carries its observation into the first ordinary transaction only', () => {
    const previous = process.env.LURUKAPS_TEST_LAYOUT
    let f
    try {
        process.env.LURUKAPS_TEST_LAYOUT = '5'
        f = petModelFixture('achievement-first-observation')
    } finally {
        if (previous === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = previous
    }
    const { store, tables, call, protocol, game } = f,
        session = {},
        now = 1800000000
    try {
        call('Login', { open_id: f.name }, session)
        store.setOnline(session.id, true, session.token)
        const baseline = () => store.read(session.id, (s) => pendingAchievementSources(s, tables, now, new Map(), true))
        const enter = () => call('EnterGame', { open_id: f.name, server_token: session.token }, session)
        const encode = protocol.encode
        protocol.encode = function (name, ...args) {
            if (name === this.byName.get('SCProtoJourneySync').rsp) throw Error('late entry codec failure')
            return encode.call(this, name, ...args)
        }
        assert.throws(enter, /late entry codec failure/)
        assert.equal(baseline(), undefined)
        protocol.encode = function (name, ...args) {
            if (name === this.byName.get('CSProtoAchievementSync').rsp) throw Error('final observation codec failure')
            return encode.call(this, name, ...args)
        }
        assert.throws(enter, /final observation codec failure/)
        assert.equal(baseline(), undefined, 'a final-stage failure must not publish prepared observation state')
        protocol.encode = encode
        let prepared = false,
            observed = 0
        const snapshot = game.activities.snapshot,
            packet = game.packet
        game.activities.snapshot = function (...args) {
            const value = snapshot.apply(this, args)
            prepared = true
            return value
        }
        game.packet = function (name, ...args) {
            if (name === 'CSProtoAchievementSync') {
                assert(prepared, 'entry observation must follow its late data producers')
                observed++
            }
            return packet.call(this, name, ...args)
        }
        const packets = enter(),
            ids = packets.map((p) => p.id)
        assert.equal(observed, 1)
        assert(
            ids.indexOf(protocol.byName.get('CSProtoAchievementSync').id) <
                ids.indexOf(protocol.byName.get('SCProtoJourneySync').id),
        )
        const dirty = baseline()
        assert(dirty instanceof Set && dirty.size === 0, 'prepared entry has no second blanket observation')
        const expected = f.state()
        expected.player.basic_info.lv = 10
        observeAchievements(tables, expected, now)
        store.transact(
            session.id,
            11237,
            (state) => {
                state.player.basic_info.lv = 10
                notifyAchievements({ state, tables, now, pushBefore() {} })
                assert.deepEqual(state.achievements, expected.achievements)
            },
            { managedRows: true, local: true, achievementSources: true },
        )
        assert(!baseline().has('home-state'))
        store.setOnline(session.id, true, 'replaced')
        assert.equal(baseline(), undefined)
    } finally {
        store.close()
    }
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

test('9191 inherits the last ecology refresh baseline and discards a rejected step', (t) => {
    const prior = process.env.LURUKAPS_TEST_LAYOUT
    let f
    try {
        process.env.LURUKAPS_TEST_LAYOUT = '5'
        f = petModelFixture('ordinary-ecology-step')
    } finally {
        if (prior === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = prior
    }
    t.after(() => f.store.close())
    f.store.setOnline(f.session.id, true, 'ordinary-ecology-step')
    f.store.transact(f.session.id, 0, (s) => {
        s.world.map_id = 100
    })
    f.call('WorldEcologyReset')
    const baseline = (s) => pendingAchievementSources(s, f.tables, 1800000000, new Map(), true)
    const dispatch = f.store.transact.bind(f.store)
    let checked = 0
    t.mock.method(f.store, 'transact', (id, op, fn, opts) =>
        dispatch(
            id,
            op,
            (s, tx) => {
                if (op === 9191) {
                    assert(baseline(s) instanceof Set)
                    checked++
                }
                return fn(s, tx)
            },
            opts,
        ),
    )
    const before = f.state()
    assert.throws(() => f.call('WorldEcologyStep', { id: 100002, step: 99 }))
    assert.deepEqual(f.state(), before)
    f.call('WorldEcologyStep', { id: 100002, step: 1 })
    assert.equal(checked, 2)
    assert.equal(f.state().ecology.events[100002].step, 1)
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
