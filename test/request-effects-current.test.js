import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestWork } from '../src/request-work.js'
import { RequestEffects } from '../src/request-effects.js'

function fixture() {
    const rows = new Map([
        ['gear', new Map([['60', Object.freeze({ lv: 0, hero: '123' })]])],
        [
            'counter',
            new Map([
                ['enhance', Object.freeze({ count: 0 })],
                ['loop', Object.freeze({ count: 1 })],
            ]),
        ],
    ])
    return { rows, work: new RequestWork({ owner: 1, revision: 0, read: (source, key) => rows.get(source)?.get(key) }) }
}
test('committed source invalidation selects dependencies without manufacturing occurrence facts', () => {
    const { work } = fixture(),
        seen = []
    const effects = new RequestEffects([
        {
            id: 'level',
            reads: [{ source: '@state', key: 'player.basic_info', inputFields: ['lv'] }],
            run: (_, batch) => seen.push(['level', batch.facts.length]),
        },
        {
            id: 'name',
            reads: [{ source: '@state', key: 'player.basic_info', inputFields: ['name'] }],
            run: () => seen.push(['name']),
        },
        { id: 'occurred', facts: ['Enhanced'], run: () => assert.fail('source invalidation is not an enhancement') },
    ])
    work.fact('request.sources', { paths: ['player.basic_info.lv'] })
    assert.deepEqual(effects.flush(work).executed, ['level'])
    assert.deepEqual(seen, [['level', 0]])
    assert.equal(effects.flush(work).runs, 0)
})
test('effect dispatch selects actual fields and keys, coalesces work and retains every occurrence fact', () => {
    const { work } = fixture(),
        seen = [],
        effects = new RequestEffects([
            {
                id: 'gear.level',
                reads: [{ source: 'gear', key: 60, fields: ['lv'] }],
                run: (unit, changes) => {
                    seen.push(changes.rows[0])
                    unit.dirtyActor(unit.get('gear', 60).hero)
                },
            },
            {
                id: 'enhance.counter',
                facts: ['Enhanced'],
                run: (unit, changes) => {
                    unit.patch('counter', 'enhance', {
                        count: unit.get('counter', 'enhance').count + changes.facts.length,
                    })
                },
            },
            {
                id: 'counter.progress',
                reads: [{ source: 'counter', key: 'enhance', fields: ['count'] }],
                run: (unit) => {
                    unit.insert('progress', 'enhance', { count: unit.get('counter', 'enhance').count })
                },
            },
            {
                id: 'unrelated-key',
                reads: [{ source: 'gear', key: 61, fields: ['lv'] }],
                run() {
                    assert.fail('unrelated key')
                },
            },
            {
                id: 'unrelated-field',
                reads: [{ source: 'gear', fields: ['grade'] }],
                run() {
                    assert.fail('unrelated field')
                },
            },
            {
                id: 'unrelated-source',
                reads: [{ source: 'pets' }],
                run() {
                    assert.fail('unrelated source')
                },
            },
        ])
    assert.equal(effects.flush(work).runs, 0)
    work.get('gear', 60)
    assert.equal(effects.flush(work).runs, 0, 'reads emit no notifications')
    work.patch('gear', 60, { lv: 1 })
    work.fact('Enhanced', { guid: 60 })
    work.patch('gear', 60, { lv: 2 })
    work.fact('Enhanced', { guid: 60 })
    assert.deepEqual(effects.flush(work).executed, ['gear.level', 'enhance.counter', 'counter.progress'])
    assert.equal(seen.length, 1)
    assert.equal(seen[0].before.lv, 0)
    assert.equal(seen[0].after.lv, 2)
    assert.equal(work.get('progress', 'enhance').count, 2)
    assert.equal(effects.flush(work).runs, 0, 'facts cannot be consumed twice')
    assert.deepEqual(work.seal().dirtyActors, ['123'])
})
test('checkpoints retain actual before/after values after returning to the committed baseline', () => {
    const { work } = fixture(),
        seen = [],
        effects = new RequestEffects([
            {
                id: 'loop',
                reads: [{ source: 'counter', key: 'loop', fields: ['count'] }],
                run: (unit, changes) => {
                    const row = changes.rows[0]
                    seen.push([row.before.count, row.after.count])
                    if (row.after.count < 2) unit.patch('counter', 'loop', { count: row.after.count + 1 })
                },
            },
        ])
    work.patch('counter', 'loop', { count: 0 })
    effects.flush(work)
    assert.deepEqual(seen, [
        [1, 0],
        [0, 1],
        [1, 2],
    ])
    assert.equal(work.get('counter', 'loop').count, 2)
})
test('membership observers ignore field edits and net-zero insertion/removal', () => {
    const { work } = fixture()
    let count = 0
    const effects = new RequestEffects([
        {
            id: 'members',
            reads: [{ source: 'gear', fields: [] }],
            run() {
                count++
            },
        },
    ])
    work.patch('gear', 60, { lv: 1 })
    effects.flush(work)
    assert.equal(count, 0)
    work.insert('gear', 61, {})
    effects.flush(work)
    assert.equal(count, 1)
    work.insert('gear', 62, {})
    work.remove('gear', 62)
    effects.flush(work)
    assert.equal(count, 1)
    work.remove('gear', 61)
    effects.flush(work)
    assert.equal(count, 2)
})
test('a shared dependency index isolates values and consumption cursors between accounts', () => {
    const a = fixture().work,
        b = fixture().work,
        effects = new RequestEffects([
            {
                id: 'record',
                facts: ['Enhanced'],
                run: (unit, changes) => {
                    unit.patch('counter', 'enhance', {
                        count: unit.get('counter', 'enhance').count + changes.facts.length,
                    })
                },
            },
        ])
    a.fact('Enhanced', {})
    effects.flush(a)
    assert.equal(a.get('counter', 'enhance').count, 1)
    assert.equal(b.get('counter', 'enhance').count, 0)
    b.fact('Enhanced', {})
    effects.flush(b)
    assert.equal(b.get('counter', 'enhance').count, 1)
})
test('divergent effects abort private work without changing committed rows', () => {
    const { rows, work } = fixture(),
        effects = new RequestEffects([
            {
                id: 'diverge',
                reads: [{ source: 'counter', key: 'loop' }],
                run: (unit) => {
                    unit.patch('counter', 'loop', { count: unit.get('counter', 'loop').count + 1 })
                },
            },
        ])
    work.patch('counter', 'loop', { count: 2 })
    assert.throws(() => effects.flush(work, { maxPasses: 3 }), /did not stabilize/)
    assert.equal(work.stats.status, 'aborted')
    assert.equal(rows.get('counter').get('loop').count, 1)
})
test('async effects cannot escape an aborted transaction or leave unhandled rejection', async () => {
    const { work } = fixture(),
        effects = new RequestEffects([
            {
                id: 'async',
                facts: ['Enhanced'],
                async run(unit) {
                    await Promise.resolve()
                    unit.patch('counter', 'loop', { count: 9 })
                },
            },
        ])
    work.fact('Enhanced', {})
    assert.throws(() => effects.flush(work), /Asynchronous request effect/)
    await new Promise(setImmediate)
    assert.equal(work.stats.status, 'aborted')
})
