import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestWork, REMOVE_FIELD } from '../src/request-work.js'

const fixture = () => {
    const source = new Map([
            ['ornaments', new Map([['60', Object.freeze({ guid: 60, lv: 0, slots: Object.freeze([0, 1]) })]])],
            ['items', new Map([['9007199254740993', Object.freeze({ guid: '9007199254740993', itemnum: 10 })]])],
        ]),
        unit = new RequestWork({ owner: '12345678901', revision: 7, read: (name, key) => source.get(name)?.get(key) })
    return { source, unit }
}
test('request reads are indexed, do not mark dirty and never copy unrelated rows', () => {
    const { unit, source } = fixture()
    for (let i = 0; i < 10000; i++) source.get('items').set(String(i), Object.freeze({ guid: String(i), itemnum: 1 }))
    const row = unit.get('ornaments', 60)
    assert.equal(unit.get('ornaments', '60'), row)
    assert.equal(unit.stats.reads, 1)
    assert.equal(unit.stats.writes, 0)
    assert.deepEqual(unit.changes(), { rows: [], facts: [], dirtyActors: [] })
    assert.equal(unit.owner, '12345678901')
    assert.throws(() => {
        row.lv++
    }, TypeError)
    unit.patch('ornaments', 60, { lv: 1 })
    const plan = unit.seal()
    assert.equal(unit.stats.reads, 1, 'unrelated item count never changes the row preparation work')
    assert.equal(plan.rows.length, 1)
    assert.deepEqual(plan.rows[0].fields, ['lv'])
})
test('request row writes coalesce final values while accepted facts retain occurrence and actor refresh merges', () => {
    const { unit, source } = fixture()
    unit.patch('ornaments', 60, { lv: 1 })
    unit.fact('OrnamentEnhanced', { guid: 60 })
    unit.patch('ornaments', 60, { lv: 2 })
    unit.fact('OrnamentEnhanced', { guid: 60 })
    unit.dirtyActor('18446744073709551614')
    unit.dirtyActor('18446744073709551614')
    const plan = unit.seal()
    assert.equal(plan.rows.length, 1)
    assert.equal(plan.rows[0].before.lv, 0)
    assert.equal(plan.rows[0].after.lv, 2)
    assert.deepEqual(plan.rows[0].fields, ['lv'])
    assert.equal(plan.facts.length, 2)
    assert.deepEqual(plan.dirtyActors, ['18446744073709551614'])
    assert.equal(source.get('ornaments').get('60').lv, 0)
    assert.throws(() => unit.patch('ornaments', 60, { lv: 3 }), /not open/)
})
test('failed or abandoned work preserves committed rows, nested values and its predecessor', () => {
    const { unit, source } = fixture(),
        input = [7, 8]
    unit.patch('ornaments', 60, { lv: 1, slots: input })
    input[0] = 99
    assert.equal(unit.get('ornaments', 60).slots[0], 7)
    assert.throws(() => {
        unit.get('ornaments', 60).slots[0] = 10
    }, TypeError)
    unit.patch('items', '9007199254740993', { itemnum: 8 })
    unit.seal()
    unit.abort()
    assert.equal(source.get('ornaments').get('60').lv, 0)
    assert.deepEqual(source.get('ornaments').get('60').slots, [0, 1])
    assert.equal(source.get('items').get('9007199254740993').itemnum, 10)
    assert.equal(unit.stats.rows, 0)
    assert.throws(() => unit.get('ornaments', 60), /not open/)
})
test('insert/delete cancellation, field presence and returning a scalar to baseline keep exact final writes', () => {
    const { unit } = fixture()
    unit.patch('ornaments', 60, { lv: 1 })
    unit.patch('ornaments', 60, { lv: 0 })
    assert.equal(unit.changes().rows.length, 0)
    unit.patch('ornaments', 60, { optional: undefined })
    assert.deepEqual(unit.changes().rows[0].fields, ['optional'])
    unit.patch('ornaments', 60, { optional: REMOVE_FIELD })
    assert.equal(unit.changes().rows.length, 0)
    unit.insert('items', '18446744073709551615', { guid: '18446744073709551615', itemnum: 1 })
    unit.remove('items', '18446744073709551615')
    assert.equal(unit.changes().rows.length, 0)
    unit.remove('ornaments', 60)
    assert.equal(unit.get('ornaments', 60), undefined)
    assert.equal(unit.changes().rows[0].operation, 'delete')
})
test('validation failure is atomic inside a work unit and independent accounts do not share pending rows', () => {
    const { source, unit: first } = fixture(),
        second = new RequestWork({
            owner: '12345678902',
            revision: 7,
            read: (name, key) => source.get(name)?.get(key),
            validate: (_name, _key, row) => {
                if (row?.lv > 10) throw Error('invalid level')
            },
        })
    first.patch('ornaments', 60, { lv: 2 })
    assert.throws(() => second.patch('ornaments', 60, { lv: 11 }), /invalid level/)
    assert.equal(second.get('ornaments', 60).lv, 0)
    assert.equal(second.changes().rows.length, 0)
    assert.equal(first.get('ornaments', 60).lv, 2)
})
