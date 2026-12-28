import test from 'node:test'
import assert from 'node:assert/strict'
import { addedRows, hasNewRow, removedIds } from '../src/roster-delta.js'

test('roster deltas preserve original order and exact mixed ID types with linear key reads', () => {
    const before = Object.freeze(['9007199254740992', '9007199254740993', 3, 4, 5])
    let reads = 0
    const rows = ['3', 5, '9007199254740993', 6].map((id) =>
        Object.freeze({
            get guid() {
                reads++
                return id
            },
        }),
    )
    assert.deepEqual(addedRows(before, rows), [rows[0], rows[3]])
    assert.deepEqual(removedIds(before, rows), ['9007199254740992', 3, 4])
    assert(reads <= 4 * rows.length)
    assert.equal(hasNewRow(before, rows), true)
    assert.equal(hasNewRow(before, [rows[2], rows[1]]), false)
    assert.deepEqual(removedIds([12, 13, 14], [{ uid: 12 }, { uid: 14 }], 'uid'), [13])
    const unchanged = before.map((guid) => ({ guid }))
    assert.deepEqual(removedIds(before, unchanged), [])
    assert.deepEqual(addedRows(before, unchanged), [])
})
