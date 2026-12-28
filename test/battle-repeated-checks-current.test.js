import assert from 'node:assert/strict'
import test from 'node:test'
import { configuration } from '../src/config.js'
import { freezeData } from '../src/plain-data.js'
import { Tables } from '../src/player.js'
import { currentCaptureResult } from '../src/pet-capture-scope.js'
import { createRebornDoorState } from '../src/reborn-door-state.js'
import { isRetiredTrialActor } from '../src/trial-actors.js'

test('a sealed door ledger is checked once, for its own account only', () => {
    const doors = createRebornDoorState(new Tables(configuration().tables)),
        state = { player: { basic_info: { id: 7 } } }
    assert(doors.enabled)
    doors.prepare(state, 1800000000, 1, () => 0)
    const ledger = state.rebornDoors
    assert(ledger)
    const damage = (row) => {
        row.nextObjectId = -1
        return row
    }
    // An editable ledger is never trusted, even after it passed once.
    doors.active(state)
    damage(ledger)
    assert.throws(() => doors.active(state), /Invalid reborn door state/)
    ledger.nextObjectId = 10000000
    // Freezing only the root leaves its cycles editable.
    const shallow = Object.freeze({ ...structuredClone(ledger) })
    state.rebornDoors = shallow
    doors.active(state)
    shallow.cycles[shallow.current].until = 0
    assert.throws(() => doors.active(state), /Invalid reborn door cycle/)

    state.rebornDoors = freezeData(structuredClone(ledger))
    const expected = doors.active(state)
    assert.equal(doors.active(state), expected)
    assert.throws(() => doors.active({ ...state, player: { basic_info: { id: 8 } } }), /Invalid reborn/)
    state.rebornDoors = freezeData(damage(structuredClone(ledger)))
    assert.throws(() => doors.active(state), /Invalid reborn door state/)
})

test('retired actors follow whichever list the state holds', () => {
    const state = (list) => ({ retiredTrialActors: list, player: {} }),
        first = Object.freeze(['11', '12']),
        second = Object.freeze(['13']),
        open = ['14']
    for (let i = 0; i < 2; i++) {
        assert.equal(isRetiredTrialActor(state(first), '11'), true)
        assert.equal(isRetiredTrialActor(state(second), '11'), false)
        assert.equal(isRetiredTrialActor(state(second), 13), true)
    }
    assert.equal(isRetiredTrialActor(state(open), '15'), false)
    open.push('15')
    assert.equal(isRetiredTrialActor(state(open), '15'), true)
    assert.equal(isRetiredTrialActor(state(undefined), '11'), false)
})

test('private capture history names are never actors', () => {
    const row = { map_id: 1 },
        state = { world: { map_id: 1 }, petCaptureResults: { 'history:5': row } }
    assert.equal(currentCaptureResult(state, 'history:5'), null)
    assert.equal(currentCaptureResult(state, '5'), null)
    assert.equal(currentCaptureResult(state, undefined), null)
})
