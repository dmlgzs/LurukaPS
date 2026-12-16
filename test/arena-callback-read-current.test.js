import test from 'node:test'
import assert from 'node:assert/strict'
import { recordArenaControlEvent } from '../src/npc-kibo-controls.js'
import { recordArenaDamageElement, arenaDamageRecord } from '../src/npc-kibo-damage-inputs.js'

test('ordinary effect callbacks return before touching arena clocks or copying the context', () => {
    const state = Object.freeze({ combat: Object.freeze({}), world: Object.freeze({ map_id: 100 }) })
    const c = Object.freeze({
        state,
        get arena_now_ms() {
            throw Error('ordinary effect must not inspect the arena clock')
        },
        get tables() {
            throw Error('ordinary effect must not inspect arena configuration')
        },
    })
    for (const op of [1, 2, 3, 7, 10]) {
        const event = { op, uniqueId: '777', tar_id: '200' }
        assert.equal(recordArenaControlEvent(c, event), undefined)
        assert.equal(recordArenaDamageElement(c, event), undefined)
    }
    assert.equal(arenaDamageRecord(c, { tar_id: '200', element_uniqueId: '777' }), null)
})

test('arena damage lookup preserves current record identity and fallback without reading time', () => {
    const record = { target: '200', client_tmp_id: 7 },
        run = { map_id: 1052, damage_elements: { 777: record } },
        c = {
            state: { world: { map_id: 1052 }, combat: { npcDuel: run } },
            get arena_now_ms() {
                throw Error('lookup is not a clock operation')
            },
        }
    assert.equal(arenaDamageRecord(c, { tar_id: '200', element_uniqueId: '777' }), record)
    assert.equal(arenaDamageRecord(c, { tar_id: '200', element_uniqueId: '0', element_tempId: 7 }), record)
    assert.equal(arenaDamageRecord(c, { tar_id: '201', element_uniqueId: '777' }), null)
    run.damage_elements[778] = { target: '200', client_tmp_id: 7 }
    assert.equal(arenaDamageRecord(c, { tar_id: '200', element_uniqueId: '0', element_tempId: 7 }), null)
    c.state.world.map_id = 100
    assert.equal(arenaDamageRecord(c, { tar_id: '200', element_uniqueId: '777' }), null)
})
