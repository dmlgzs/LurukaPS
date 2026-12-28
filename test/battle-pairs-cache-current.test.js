import test from 'node:test'
import assert from 'node:assert/strict'
import { pairs, pairValue } from '../src/battle.js'

test('attribute parsing cache preserves mutable result ownership, ordering, errors and changed input text', () => {
    const text = '1#2|3#4|1#8|5#',
        first = pairs(text)
    assert.deepEqual(
        [...first],
        [
            [1, 8],
            [3, 4],
        ],
    )
    first.set(1, 99)
    first.set(7, 10)
    first.delete(3)
    assert.equal(pairValue(text, 1), 8)
    assert.equal(pairValue(text, 3), 4)
    assert.equal(pairValue(text, 99), undefined)
    assert.deepEqual(
        [...pairs(text)],
        [
            [1, 8],
            [3, 4],
        ],
        'caller mutation must not poison later actors',
    )
    const second = pairs(text)
    second.clear()
    assert.deepEqual(
        [...pairs(text)],
        [
            [1, 8],
            [3, 4],
        ],
    )
    let current = '110#4170'
    const source = { toString: () => current }
    assert.equal(pairs(source).get(110), 4170)
    current = '110#5000'
    assert.equal(pairs(source).get(110), 5000, 'new table contents cannot reuse old parsed numbers')
    assert.equal(pairValue(source, 110), 5000)
    for (const value of [null, undefined, '', 0, false]) assert.equal(pairs(value).size, 0)
    for (const value of [null, undefined, '', 0, false]) assert.equal(pairValue(value, 1), undefined)
    for (const value of ['0#2', '1#Infinity', '1#2#3', '1', 'a#2']) {
        assert.throws(() => pairs(value), /Invalid attribute pair/)
        assert.throws(() => pairValue(value, 1), /Invalid attribute pair/)
    }
    assert.equal(pairs('2#1e2').get(2), 100)
})
