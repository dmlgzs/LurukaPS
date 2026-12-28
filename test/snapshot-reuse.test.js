import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { sameCollection, packCollections, writableLayouts } from '../src/entity-layout.js'

test('equal detached collections keep the index without sharing mutable rows or losing order', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    try {
        const plan = new Map([['journey.targets', writableLayouts(db.db, true).get('journey.targets')]])
        const freeze = (value) => {
            if (value && typeof value === 'object') {
                Object.values(value).forEach(freeze)
                Object.freeze(value)
            }
            return value
        }
        const pack = (targets, previous = new Map()) =>
            packCollections({ journey: { targets } }, previous, freeze, () => {}, plan)
        const first = pack({ a: { value: 1 }, b: { value: 2 } })
        const input = structuredClone(first.groups.get('journey.targets').value)
        const same = pack(input, first.groups)
        assert.equal(same.groups.get('journey.targets'), first.groups.get('journey.targets'))
        assert.deepEqual(same.changes, [])
        input.a.value = 3
        assert.equal(same.groups.get('journey.targets').value.a.value, 1)
        assert(pack(input, first.groups).changes.length > 0)
        assert(pack({ b: { value: 2 }, a: { value: 1 } }, first.groups).changes.length > 0)
        assert.equal(sameCollection([1], Object.freeze([1, 2])), false)
        assert.equal(sameCollection({}, { a: 1 }), false)
    } finally {
        db.close()
    }
})

test('collection reuse preserves legacy fields, failed commits and detached loads', () => {
    const db = new Store(':memory:', { layoutVersion: 5 })
    try {
        db.login('snapshot-reuse', () => ({
            player: { basic_info: { id: 1 } },
            world: { map_id: 100 },
            journey: { targets: { a: { value: 1, oldField: [2] } } },
            petCatchPreviews: { a: { value: 7 } },
        }))
        const before = db.load(1)
        const update = () =>
            db.transact(
                1,
                11237,
                (state) => {
                    state.journey.targets.a.value = 3
                    state.petCatchPreviews.a.value = 9
                },
                { local: true, managedRows: true },
            )
        db.db.exec("CREATE TRIGGER reject_reuse BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'reject reuse'); END")
        assert.throws(update, /reject reuse/)
        assert.deepEqual(db.load(1), before)
        db.db.exec('DROP TRIGGER reject_reuse')
        update()
        const saved = db.load(1).state
        assert.deepEqual(saved.journey.targets.a, { value: 3, oldField: [2] })
        assert.equal(saved.petCatchPreviews.a.value, 9)
        saved.journey.targets.a.oldField.push(4)
        assert.deepEqual(db.load(1).state.journey.targets.a.oldField, [2])
    } finally {
        db.close()
    }
})
