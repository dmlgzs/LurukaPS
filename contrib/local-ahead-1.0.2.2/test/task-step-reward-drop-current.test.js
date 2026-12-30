import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { ErrorCode } from '../src/error-codes.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    catalog = new WorldObjectCatalog(tables),
    steps = tables.get('task_step'),
    dropRows = tables.get('drop')

// task_step.reward is a drop group id (drop.dropId), not drop.id and not a
// reward_type entry: every nonzero value in the client table must resolve, and
// the task reward path passes it straight to WorldObjectCatalog.drops().
test('success: every nonzero task_step.reward resolves as a drop group', () => {
    const rewarded = steps.filter((row) => row.reward)
    assert.ok(rewarded.length > 0)
    for (const step of rewarded) {
        assert.ok(
            dropRows.some((row) => row.dropId === step.reward),
            `task_step ${step.id} reward ${step.reward} has no drop rows`,
        )
        assert.ok(Array.isArray(catalog.drops(step.reward, () => 0)))
    }
})

test('boundary: reward 0 is the empty sentinel and never reaches drops', () => {
    const empty = steps.filter((row) => !row.reward)
    assert.ok(empty.length > 0)
    // The handler filters `s.reward`, so 0 is never looked up; drop has no 0 group.
    assert.equal(dropRows.some((row) => row.dropId === 0), false)
    assert.throws(
        () => catalog.drops(0, () => 0),
        (error) => error.code === ErrorCode.GameConfig && /Unknown world drop/.test(error.message),
    )
})

test('invalid: an unknown reward group fails with a clear config error, not a crash', () => {
    const known = new Set(dropRows.map((row) => row.dropId))
    let unknown = 1
    while (known.has(unknown)) unknown++
    assert.throws(
        () => catalog.drops(unknown, () => 0),
        (error) => error.code === ErrorCode.GameConfig && /Unknown world drop/.test(error.message),
    )
})
