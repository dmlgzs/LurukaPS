import test from 'node:test'
import assert from 'node:assert/strict'
import { immutableObservation } from '../src/immutable-observation.js'
import { taskIdIndex } from '../src/task-id-index.js'

test('observation inputs isolate callers, mutable descendants, failed checks and declined results', () => {
    const observe = immutableObservation(),
        owner = {},
        one = Object.freeze({ value: 1 }),
        two = Object.freeze({ value: 2 }),
        tuple = [one]
    let calls = 0
    const calculate = (inputs) => observe(owner, inputs, () => (++calls, inputs[0].value))
    assert.equal(calculate(tuple), 1)
    tuple[0] = two
    assert.equal(calculate([two]), 2, 'a retained input tuple cannot rewrite an accepted snapshot')
    assert.equal(calculate([two]), 2)
    assert.equal(calls, 2)
    const mutable = { value: 3 }
    assert.equal(calculate([mutable]), 3)
    mutable.value = 4
    assert.equal(calculate([mutable]), 4)
    assert.equal(calls, 4)
    const failed = immutableObservation()
    assert.throws(
        () =>
            failed(owner, [one], () => {
                throw Error('observation failed')
            }),
        /observation failed/,
    )
    assert.equal(
        failed(owner, [one], () => 9),
        9,
    )
    const declined = immutableObservation()
    let attempts = 0
    declined(
        owner,
        [one],
        () => ++attempts,
        () => false,
    )
    declined(
        owner,
        [one],
        () => ++attempts,
        () => false,
    )
    assert.equal(attempts, 2, 'an effectful or incomplete observation cannot establish a reusable result')
})

test('deep immutability proof never remembers part of a failed cyclic or symbolic graph', () => {
    const observe = immutableObservation(),
        a = {},
        b = {},
        child = { value: 1 },
        owner = {},
        other = {},
        symbol = Symbol('mutable child')
    a.b = b
    a.child = child
    b.a = a
    Object.freeze(a)
    Object.freeze(b)
    assert.equal(
        observe(owner, [a], () => child.value),
        1,
    )
    assert.equal(
        observe(other, [b], () => child.value),
        1,
    )
    child.value = 2
    assert.equal(
        observe(other, [b], () => child.value),
        2,
    )
    const hidden = Object.freeze({ [symbol]: child })
    assert.equal(
        observe(owner, [hidden], () => child.value),
        2,
    )
    child.value = 3
    assert.equal(
        observe(owner, [hidden], () => child.value),
        3,
    )
})

test('task membership follows real replacements and exposes no shared mutation channel', () => {
    const records = Object.freeze([Object.freeze({ task_id: 1, count: 1 })]),
        before = taskIdIndex(records, true)
    assert(before.has(1))
    assert.equal(before.add, undefined)
    assert.equal(taskIdIndex(records, true), before)
    const pending = [{ task_id: 1, count: 0 }]
    assert.equal(taskIdIndex(pending, true).has(1), false)
    pending[0].count = 1
    assert.equal(taskIdIndex(pending, true).has(1), true)
    assert(before.has(1), 'an uncommitted edit cannot change a published observation')
    const replacement = Object.freeze([Object.freeze({ task_id: 2, count: 1 })])
    assert.equal(taskIdIndex(replacement, true).has(1), false)
    assert.equal(taskIdIndex(replacement, true).has(2), true)
})
