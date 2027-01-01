import test from 'node:test'
import assert from 'node:assert/strict'
import { KiboTourSystem } from '../src/kibo-tours.js'

test('a finished trip is due in any activity', () => {
    const due = (activities) => KiboTourSystem.prototype.due({ activities }, 100),
        trip = (state, end_time) => ({ kiboTour: { runs: { 7: { state, end_time } } } })
    assert.equal(due(undefined), false)
    assert.equal(due({ 1: {}, 2: { kiboTour: {} }, 3: trip(0, 101), 4: trip(1, 50) }), false)
    assert.equal(due({ 1: {}, 2: trip(0, 101), 3: trip(0, 100) }), true)
})
