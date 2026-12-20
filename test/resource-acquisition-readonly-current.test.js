import test from 'node:test'
import assert from 'node:assert/strict'
import { queryDraft } from '../src/query-draft.js'
import { publishRows, readBag, trackedRows, changedRows, editStacks } from '../src/dirty-rows.js'
import { acquiredResourceCount, ownedResourceCount, recordResourceAcquisition } from '../src/item-acquisition.js'
import { addItems } from '../src/inventory.js'

function freeze(value) {
    if (value && typeof value === 'object') {
        for (const child of Object.values(value)) freeze(child)
        Object.freeze(value)
    }
    return value
}

test('resource count reads preserve the published bag and home, and later grants keep sparse edits and history', () => {
    const base = freeze({
        player: {
            sbag_infos: {
                items: [
                    { itemid: 306000, itemnum: 2, itemtype: 3, guid: '1' },
                    { itemid: 306000, itemnum: 3, itemtype: 3, guid: '2', deadtime: 1 },
                    { itemid: 306001, itemnum: 8, itemtype: 3, guid: '3' },
                ],
            },
        },
        home: { inventory: [{ build_id: 10000, total_num: 2, used_num: 1 }] },
        itemAcquisitionCounts: { '3:306000': 4, '13:10000': 1 },
        inventoryVersion: 1,
        nextItemGuid: '4',
    })
    publishRows(base.player.sbag_infos.items)
    const draft = queryDraft(base, true, true),
        state = draft.state,
        clone = globalThis.structuredClone
    let clones = 0
    globalThis.structuredClone = (...args) => {
        clones++
        return clone(...args)
    }
    try {
        assert.equal(ownedResourceCount(state, 3, 306000), 5)
        assert.equal(acquiredResourceCount(state, 3, 306000), 5)
        assert.equal(acquiredResourceCount(state, 13, 10000), 2)
        assert.equal(ownedResourceCount(state, 0, 306000), 0)
        assert.strictEqual(readBag(state.player), base.player.sbag_infos)
        assert(draft.borrowed('home'))
        assert(draft.borrowed('itemAcquisitionCounts'))
        assert.equal(clones, 0, 'a scalar count must not request a writable collection')
    } finally {
        globalThis.structuredClone = clone
    }

    recordResourceAcquisition(state, 3, 306000, 2)
    addItems(state, [{ itemid: 306000, itemnum: 2 }])
    recordResourceAcquisition(state, 3, 306000, 3)
    addItems(state, [{ itemid: 306000, itemnum: 3 }])
    assert.equal(acquiredResourceCount(state, 3, 306000), 10)
    assert.equal(ownedResourceCount(state, 3, 306000), 10)
    assert.equal(state.itemAcquisitionCounts['3:306000'], 10)
    const items = readBag(state.player).items
    assert(trackedRows(items))
    assert.deepEqual(changedRows(base.player.sbag_infos.items, items), new Set(['0']))
    assert.strictEqual(items[2], base.player.sbag_infos.items[2])
    editStacks(state, (rows, write) => {
        write(rows[0]).itemnum = 0
    })
    assert.equal(ownedResourceCount(state, 3, 306000), 3)
    assert.equal(acquiredResourceCount(state, 3, 306000), 10, 'consumption does not erase acquisition history')
    state.home.inventory[0].total_num = 7
    assert.equal(acquiredResourceCount(state, 13, 10000), 7)
    recordResourceAcquisition(state, 13, 10000, 1)
    state.home.inventory[0].total_num++
    assert.equal(acquiredResourceCount(state, 13, 10000), 8)
    assert.equal(base.home.inventory[0].total_num, 2)
    assert.equal(base.player.sbag_infos.items[0].itemnum, 2)
    assert.equal(base.itemAcquisitionCounts['3:306000'], 4)
    assert.equal(base.itemAcquisitionCounts['13:10000'], 1)

    state.player.sbag_infos = { items: [{ itemid: 306000, itemnum: 14 }] }
    assert.equal(acquiredResourceCount(state, 3, 306000), 14, 'a replacement is visible in the same draft')
})
