import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { updateExplorationCounts } from '../src/exploration-progress.js'
import { publishRows, changedRows } from '../src/dirty-rows.js'
import { ErrorCode } from '../src/error-codes.js'

test('immutable exploration list shares untouched rows and rejects a changed shallow-frozen input', () => {
    const tables = new Tables(configuration().tables),
        id = 100004701
    const saved = Object.freeze([
        Object.freeze({ exploration_id: id, num: 2, complete: false }),
        Object.freeze({ exploration_id: 100004705, num: 1, complete: false }),
    ])
    publishRows(saved)
    const state = { exploration: { map_info: [{ map_id: 100, lv: 1, exp: 355, rewards: [1] }], mission_info: saved } }
    const run = (num) =>
        updateExplorationCounts(tables, state, 1800000000, [{ id, num, total: 20 }], (key) => warnings.push(key))
    const warnings = []
    assert.equal(run(1), null)
    assert.deepEqual(warnings, [id])
    const delta = run(3)
    assert.equal(delta.map_info[0].exp, 365)
    assert.equal(saved[0].num, 2)
    assert.equal(state.exploration.mission_info[0].num, 3)
    assert.strictEqual(state.exploration.mission_info[1], saved[1])
    assert.deepEqual([...changedRows(saved, state.exploration.mission_info)], ['0'])
    assert.equal(run(3), null)
    const mutable = structuredClone(state.exploration.mission_info)
    state.exploration.mission_info = Object.freeze(mutable)
    assert.equal(run(3), null)
    mutable[1].exploration_id = id
    assert.throws(() => run(4), { code: ErrorCode.GameConfig })
})
