import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { CombatLayout } from '../src/combat-layout.js'
import { readDraftField, recordRowEdit, trackedRows } from '../src/dirty-rows.js'

test('typed actors and actual task edits publish sparse isolated rows and retain their baseline on failure', () => {
    const db = new Store(':memory:', { layoutVersion: 5 }),
        pack = CombatLayout.prototype.pack,
        actor = '216172782118284065',
        other = '216172782118284066'
    let last
    CombatLayout.prototype.pack = function (...args) {
        const result = pack.apply(this, args)
        last = result.changes
        return result
    }
    try {
        db.login('sparse-row-current', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            combat: { entities: { [actor]: { hp: 10 }, [other]: { hp: 20 } } },
            tasks: [1, 2].map((task_id) => ({ task_id, status: 1, nodes: [] })),
        }))
        db.setOnline(1, true, 'sparse-row-current')
        const run = (fn) => db.transact(1, 11234, fn, { local: true, managedRows: true, skipUnchanged: true }),
            tasks = run((s) => readDraftField(s, 'tasks'))
        assert(trackedRows(tasks))
        let retained
        run((s) => {
            s.combat.entities[actor].hp--
            s.tasks = tasks.slice()
            s.tasks[0] = { ...tasks[0], status: 2 }
            recordRowEdit(tasks, s.tasks, 0)
            retained = s.tasks
        })
        assert.deepEqual(
            last.rows.filter((r) => r[0] === 'entities').map((r) => r[1]),
            [actor],
        )
        assert.deepEqual(
            last.collections.filter((r) => r[0] === 'tasks').map((r) => r[1]),
            ['1'],
        )
        retained[0].status = 99
        assert.equal(db.load(1).state.tasks[0].status, 2, 'publication never retains a mutable handler row')
        assert.equal(db.load(1).state.combat.entities[other].hp, 20)
        const before = db.load(1).state
        db.db.exec(
            "CREATE TEMP TRIGGER reject_sparse BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject sparse'); END",
        )
        assert.throws(
            () =>
                run((s) => {
                    const base = readDraftField(s, 'tasks')
                    s.tasks = base.slice()
                    s.tasks[1] = { ...base[1], status: 3 }
                    recordRowEdit(base, s.tasks, 1)
                    s.combat.entities[other].hp--
                }),
            /reject sparse/,
        )
        db.db.exec('DROP TRIGGER reject_sparse')
        assert.deepEqual(db.load(1).state, before)
        run((s) => {
            const base = readDraftField(s, 'tasks')
            s.tasks = base.slice().reverse()
            recordRowEdit(base, s.tasks, 0)
        })
        assert.deepEqual(
            db.load(1).state.tasks.map((r) => r.task_id),
            [2, 1],
            'reordering uses the complete ordinal path',
        )
    } finally {
        CombatLayout.prototype.pack = pack
        db.close()
    }
})
