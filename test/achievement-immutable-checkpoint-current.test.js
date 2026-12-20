import test from 'node:test'
import assert from 'node:assert/strict'
import { watchAchievementWrites, checkAchievementWrites } from '../src/achievement-write-sources.js'
import {
    publishRows,
    trackedRows,
    editStacks,
    acceptAchievementSources,
    pendingAchievementSources,
} from '../src/dirty-rows.js'

test('published immutable checkpoints are retained while escaped mutable replacements still detect later writes', () => {
    const tables = {},
        items = Object.freeze([Object.freeze({ itemid: 360004, itemnum: 1, guid: '1' })]),
        state = { player: { basic_info: { id: 1, lv: 1 }, sbag_infos: { items } }, achievements: { entries: {} } },
        clone = globalThis.structuredClone
    publishRows(items)
    const accept = () => acceptAchievementSources(state, tables, 1, new Map())
    accept()
    let publishedCopies = 0
    const finish = watchAchievementWrites(state)
    globalThis.structuredClone = function (value, ...args) {
        if (trackedRows(value)) publishedCopies++
        return clone(value, ...args)
    }
    const check = () => {
        checkAchievementWrites(state)
        return pendingAchievementSources(state, tables, 1, new Map(), true)
    }
    try {
        const retained = state.player.sbag_infos
        editStacks(state, (rows, edit) => {
            edit(rows[0]).itemnum++
        })
        assert.deepEqual(check(), new Set(['card-stock']))
        assert.equal(publishedCopies, 0, 'a changed published immutable collection needs no checkpoint clone')
        accept()
        assert.deepEqual(check(), new Set())
        // Dropping the version token must restore the normal mutable snapshot
        // contract, even if this replacement initially has exactly equal data.
        retained.items = retained.items.map((row) => ({ ...row }))
        assert.deepEqual(check(), new Set())
        retained.items[0].itemnum++
        assert.deepEqual(check(), new Set(['card-stock']))
        accept()
        const shallowFrozen = Object.freeze(retained.items.map((row) => ({ ...row })))
        retained.items = shallowFrozen
        assert.deepEqual(check(), new Set())
        shallowFrozen[0].itemnum++
        assert.deepEqual(check(), new Set(['card-stock']))
        accept()
        shallowFrozen[0].itemnum++
        assert.deepEqual(check(), new Set(['card-stock']), 'a frozen head without publication proof still detaches')
        accept()
        assert.deepEqual(check(), new Set())
        retained.items[0].itemnum++
        assert.deepEqual(check(), new Set(['card-stock']))
        assert.equal(items[0].itemnum, 1)
        assert.equal(publishedCopies, 0)
    } finally {
        globalThis.structuredClone = clone
        finish()
    }
})
