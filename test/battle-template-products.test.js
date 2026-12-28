import test from 'node:test'
import assert from 'node:assert/strict'
import { templateProducts } from '../src/battle.js'

test('template products isolate dynamic additions, use both texts and preserve order and precision', () => {
    const base = '5#11.25|1#0|9#19',
        factor = '1#3|5#0.123456789|4#7'
    const attrs = templateProducts(base, factor)
    const expected = [
        [5, 11.25 * 0.123456789],
        [1, 0],
    ]
    assert.deepEqual([...attrs], expected)
    attrs.set(1, 999).delete(5)
    assert.deepEqual([...templateProducts(base, factor)], expected)
    assert.deepEqual([...templateProducts(base, '5#2')], [[5, 22.5]])
    assert.deepEqual([...templateProducts('1#4', factor)], [[1, 12]])
    assert.throws(() => templateProducts(base, '5#bad'), /Invalid attribute pair/)
})
