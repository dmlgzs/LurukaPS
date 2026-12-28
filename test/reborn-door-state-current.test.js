import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { createRebornDoorState, rebornDoorLocalCycle } from '../src/reborn-door-state.js'
import policy from '../configs/reborn-door-policy.json' with { type: 'json' }
import { ErrorCode } from '../src/error-codes.js'

test('reborn policy selects current quantities once, retains entered cycle and preserves explicit disabled and unapproved guards', () => {
    const tables = new Tables(configuration().tables),
        state = { player: { basic_info: { id: 1 } }, world: { map_id: 100 } },
        now = 1800000000,
        offPolicy = { ...policy, enabled: false, reviewOnly: true, humanApproved: false },
        off = createRebornDoorState(
            {
                get: () => {
                    throw Error('Disabled model must not load tables')
                },
            },
            offPolicy,
        )
    assert.equal(offPolicy.enabled, false)
    assert.equal(offPolicy.humanApproved, false)
    assert.equal(policy.enabled, true)
    assert.equal(policy.humanApproved, true)
    assert.equal(
        off.prepare(state, now, 1, () => 0),
        false,
    )
    assert.equal(off.active(state), null)
    assert.equal(state.rebornDoors, undefined)
    assert.throws(
        () => createRebornDoorState(tables, { ...policy, enabled: true, humanApproved: false }),
        (error) => error.code === ErrorCode.FunctionClosed,
    )
    const runtime = createRebornDoorState(tables, { ...policy, enabled: true }, { candidate: true }),
        initial = structuredClone(state)
    assert.throws(
        () => runtime.prepare(state, now, 1, () => 0.5),
        (error) => error.code === ErrorCode.GameConfig,
    )
    assert.deepEqual(state, initial, 'An invalid draw never leaves a partial selection')
    assert.equal(
        runtime.prepare(state, now, 1, () => 0),
        true,
    )
    const cycle = rebornDoorLocalCycle(now, policy.resetHour),
        selected = state.rebornDoors.cycles[cycle.key].doors,
        model = runtime.model(),
        expected = [...model.groups.values()].reduce((sum, entry) => sum + entry.row.rebornQuantity, 0)
    assert.equal(Object.keys(selected).length, expected)
    assert.equal(new Set(Object.keys(selected)).size, expected)
    const committed = structuredClone(state)
    assert.equal(
        runtime.prepare(state, now + 1, 1, () => {
            throw Error('No reroll')
        }),
        false,
    )
    assert.deepEqual(state, committed)
    const inactive = [...model.portals.values()].find((portal) => !selected[portal.key])
    assert(inactive)
    assert.throws(
        () => runtime.admitEntry(state, inactive.entry.id, now),
        (error) => error.code === ErrorCode.PointInvalid,
    )
    assert.deepEqual(state, committed)
    const key = Object.keys(selected)[0],
        portal = model.portals.get(key)
    state.worldObjects = { [`${portal.entry.cityId}:10000000`]: { existing: true } }
    const admission = runtime.admitEntry(state, portal.entry.id, now),
        entered = runtime.enter(state, admission, now)
    assert.equal(entered.identity.objectId, 10000001, 'Existing dynamic IDs are skipped')
    state.world.map_id = portal.entry.cityId
    assert.equal(runtime.active(state).identity.cycle, cycle.key)
    assert.equal(
        runtime.prepare(state, cycle.until + 1, 1, () => 0),
        true,
    )
    assert.equal(Object.keys(state.rebornDoors.cycles).length, 2)
    assert.equal(runtime.active(state).identity.cycle, cycle.key, 'A new day does not replace an entered instance')
    assert.equal(runtime.leave(state), true)
    assert.equal(runtime.active(state), null)
    assert.equal(Object.keys(state.rebornDoors.cycles).length, 1)
    assert.equal(runtime.leave(state), false)
    const owner = structuredClone(state)
    state.rebornDoors.ownerId = 2
    assert.throws(
        () => runtime.prepare(state, cycle.until + 2, 1, () => 0),
        (error) => error.code === ErrorCode.GameConfig,
    )
    state.rebornDoors.ownerId = 1
    assert.deepEqual(state, owner)
})
