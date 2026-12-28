import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { queryDraft, readDraftField } from '../src/query-draft.js'
import { combatEnemyRoot, combatEntityView, rememberCombatEnemyPresentation } from '../src/combat-enemy-lifecycle.js'

test('AOI reads one current life and leaves historical presentation maps unopened', () => {
    const id = '216172782119884135',
        root = combatEnemyRoot(id)
    const base = {
        combat: {
            map_id: 100,
            runtimeEpoch: 4,
            entities: { [id]: { pack_id: 123, hp: 20 } },
            enemyTerminals: { [id]: { generation: 3, pack_id: 123, hp: 0 } },
            enemyActivations: { [root]: { generation: 3, packIds: [123] } },
        },
        combatEnemyPresentations: Object.freeze({
            100: Object.freeze({}),
            get 101() {
                throw Error('unrelated map')
            },
        }),
    }
    const { state } = queryDraft(base, true, true)
    assert.equal(combatEntityView(state.combat, id).hp, 0)
    state.combat.enemyActivations[root].generation++
    assert.equal(combatEntityView(state.combat, id).hp, 20)
    rememberCombatEnemyPresentation(state, id, 123)
    assert.equal(state.combatEnemyPresentations[100][id].pack_id, 123)
    assert.deepEqual(base.combatEnemyPresentations[100], {})
    assert.equal(base.combat.enemyActivations[root].generation, 3)
})

test('trusted observation does not detach a field and follows edits, replacements and deletion', () => {
    const base = { journey: { targets: { a: { value: 1 } } } }
    const { state, borrowed } = queryDraft(base, true, true)
    assert.equal(readDraftField(state, 'journey'), base.journey)
    assert(borrowed('journey'))
    state.journey.targets.a.value = 2
    assert.equal(readDraftField(state, 'journey').targets.a.value, 2)
    assert.equal(base.journey.targets.a.value, 1)
    state.journey = { targets: {} }
    assert.deepEqual(readDraftField(state, 'journey'), { targets: {} })
    delete state.journey
    assert.equal(readDraftField(state, 'journey'), undefined)
})

test('local projection borrows untouched branches but retained references remain private', () => {
    const base = { player: { basic_info: { lv: 1 }, untouched: [{ x: 1 }] }, home: { builds: [] }, extra: { n: 1 } }
    const draft = queryDraft(base, true, true)
    draft.state.player.basic_info.lv++
    const saved = draft.projection()
    assert.equal(saved.player.untouched, base.player.untouched)
    assert.equal(saved.home, base.home)
    assert.equal(base.player.basic_info.lv, 1)
    draft.state.player.untouched[0].x++
    assert.equal(saved.player.untouched[0].x, 1)
    draft.state.player = { basic_info: { lv: 3 } }
    assert.deepEqual(draft.projection().player, { basic_info: { lv: 3 } })
})

test('local AOI borrows immutable rows within one revision lineage and detaches on writes', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    try {
        for (const id of [1, 2]) {
            db.login('aoi-' + id, () => ({
                player: { basic_info: { id } },
                world: { map_id: 100 },
                legacy: { inner: { n: 1 } },
                worldObjectAoi: { scene: { id: 1 } },
                combat: { enemyActivations: { one: { generation: 1 } } },
                battleMessageProgress: { values: { a: 1 } },
                gacha: { draw_receipts: {} },
            }))
            db.setOnline(id, true, 'aoi-' + id)
        }
        const run = (fn, id = 1) => db.transact(id, 11234, fn, { local: true, managedRows: true })
        const view = (s) => [
            readDraftField(s, 'legacy'),
            readDraftField(s, 'worldObjectAoi'),
            readDraftField(s.combat, 'enemyActivations').one,
        ]
        const before = run(view)
        assert(before.every(Object.isFrozen))
        assert(Object.isFrozen(before[0].inner))
        run((s) => view(s).forEach((v, i) => assert.equal(v, before[i])))
        run((s) => view(s).forEach((v, i) => assert.notEqual(v, before[i])), 2)
        const update = (s) => {
            s.legacy.inner.n++
            s.worldObjectAoi.scene.id++
            s.combat.enemyActivations.one.generation++
            s.battleMessageProgress.values.a++
            return s.legacy
        }
        assert.throws(
            () =>
                run((s) => {
                    update(s)
                    throw Error('abort')
                }),
            /abort/,
        )
        run((s) => view(s).forEach((v, i) => assert.equal(v, before[i])))
        const retained = run(update)
        retained.inner.n++
        const after = run(view)
        after.forEach((v, i) => assert.notEqual(v, before[i]))
        assert.deepEqual([after[0].inner.n, after[1].scene.id, after[2].generation], [2, 2, 2])
        assert.equal(db.load(1).state.battleMessageProgress.values.a, 2)
        assert.deepEqual(db.load(1).state.gacha.draw_receipts, {})
        assert.equal(db.load(2).state.legacy.inner.n, 1)
    } finally {
        db.close()
    }
})

test('local AOI edits preserve pending writes, old fields and rollback after a failed commit', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    try {
        db.login('local', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            legacy: { v: 1 },
            home: { builds: [] },
        }))
        db.transact(
            1,
            11073,
            (s) => {
                s.world.area_id = 10
            },
            { defer: true },
        )
        const before = db.load(1)
        const run = () =>
            db.transact(
                1,
                11237,
                (s) => {
                    s.home.builds.push({ guid: 1 })
                    s.player.basic_info.lv = 2
                    s.extra = { ok: true }
                },
                { managedRows: true, local: true },
            )
        db.db.exec("CREATE TRIGGER reject_local BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject local'); END")
        try {
            assert.throws(run, /reject local/)
            assert.deepEqual(db.load(1), before)
        } finally {
            db.db.exec('DROP TRIGGER reject_local')
        }
        run()
        const { state } = db.load(1)
        assert.equal(state.world.area_id, 10)
        assert.equal(state.player.basic_info.lv, 2)
        assert.deepEqual(state.legacy, { v: 1 })
        assert.equal(state.home.builds.length, 1)
    } finally {
        db.close()
    }
})
