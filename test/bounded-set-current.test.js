import test from 'node:test'
import assert from 'node:assert/strict'
import { boundedSet } from '../src/combat-state.js'

test('bounded records retain own-key updates and numeric/insertion eviction order', () => {
    const map = Object.assign(Object.create({ inherited: 'old' }), { 10: 'ten', 2: 'two', large: 'third' })
    boundedSet(map, '10', 'updated', 3)
    assert.deepEqual(Object.keys(map), ['2', '10', 'large'])
    assert.equal(map['10'], 'updated')
    boundedSet(map, '1', 'one', 3)
    assert.deepEqual(Object.keys(map), ['1', '10', 'large'])
    assert(!Object.hasOwn(map, '2'))
    boundedSet(map, 'inherited', 'now-own', 3)
    assert.deepEqual(Object.keys(map), ['10', 'large', 'inherited'])
    assert(Object.hasOwn(map, 'inherited'))
    boundedSet(map, 'last', 'fourth', 3)
    assert.deepEqual(Object.keys(map), ['large', 'inherited', 'last'])
})
