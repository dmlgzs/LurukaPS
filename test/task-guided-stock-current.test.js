import test from 'node:test'
import assert from 'node:assert/strict'
import { guidedConditionValue } from '../src/guided-conditions.js'
import { publishRows, registerBagView, editStacks } from '../src/dirty-rows.js'
import { indexRoster } from '../src/roster-index.js'
import { managePets, editPet } from '../src/roster-draft.js'

test('806006 reads exact bag totals without opening a writable copy and sees the next spend', () => {
    const items = Object.freeze(
        [
            { guid: '11', itemid: 307006, itemnum: 2 },
            { guid: '12', itemid: 307006, itemnum: 1 },
            { guid: '13', itemid: 307007, itemnum: 4 },
        ].map(Object.freeze),
    )
    publishRows(items)
    const bag = Object.freeze({ items })
    const player = {
        get sbag_infos() {
            assert.fail('read of the published bag opened the writable view')
        },
        set sbag_infos(value) {
            Object.defineProperty(this, 'sbag_infos', { value, writable: true, configurable: true })
        },
    }
    registerBagView(player, bag)
    const state = { player }
    const counts = () => [10023, 10024, 10025].map((id) => guidedConditionValue(id, state))
    assert.deepEqual(counts(), [3, 4, 0])
    editStacks(state, (rows, write) => {
        write(rows[0]).itemnum--
    })
    assert.deepEqual(counts(), [2, 4, 0])
    assert.equal(items[0].itemnum, 2)
})

test('106015 counts the actual assigned farm worker and sees an edited binding immediately', () => {
    const worker = Object.freeze({ guid: '146267048295530497', work_status: 5, work_build: 20, capacity_id: 1002 })
    const pets = Object.freeze([worker])
    indexRoster({ value: pets, rows: new Map([[worker.guid, { value: worker, ordinal: 0 }]]) })
    const house = {
        guid: 20,
        build_type: 16,
        locate: { block_id: 101 },
        auto_info: { water_pet: worker.guid, plant_pet: '0' },
    }
    const state = { pets, home: { builds: [house] } }
    managePets(state, structuredClone)
    assert.equal(guidedConditionValue(10047, state), 1)
    editPet(state, worker.guid).work_build = 21
    assert.equal(guidedConditionValue(10047, state), 0)
    assert.equal(worker.work_build, 20)
})
