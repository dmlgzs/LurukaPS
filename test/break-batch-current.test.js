import test from 'node:test'
import assert from 'node:assert/strict'
import { tickServerBreaks } from '../src/combat-break.js'

test('one Break tick detaches only the due maps and preserves frozen timers, notifications and expiry order', () => {
    const start = 1800000000000
    const ids = [1, 2, 3, 4].map((i) => String((3n << 56n) | BigInt(i)))
    const [recovering, ending, waiting, retired] = ids
    const activated = { active: true, generation: 1, packIds: [400084] }
    const row = {
        pack_id: 400084,
        generation: 1,
        weak_state: 1,
        value: 0,
        max: 7000,
        last_tick_ms: start,
        last_damage_ms: start,
        next_ms: start + 1000,
        start_ms: start,
        breakMs: 19000,
        end_ms: start + 19000,
        finish_ms: start + 20000,
    }
    const published = Object.freeze({
        [recovering]: Object.freeze(row),
        [ending]: Object.freeze({ ...row, end_ms: start + 500, finish_ms: start + 900 }),
        [waiting]: Object.freeze({ ...row, next_ms: start + 5000 }),
        [retired]: Object.freeze({ ...row, generation: 2 }),
    })
    const values = Object.freeze({ [waiting]: Object.freeze({ val: 0 }) })
    const battle = {
        map_id: 6207,
        serverBreaks: published,
        breakValues: values,
        enemyActivations: Object.fromEntries(ids.map((id) => [id, activated])),
    }
    const out = []
    const context = {
        state: { world: { map_id: 6207 }, combat: battle },
        now: start / 1000,
        arena_now_ms: start,
        push(name, data) {
            assert.equal(name, 'CSProtoFightBreakNtf')
            out.push(data.infos[0])
        },
    }
    tickServerBreaks(context)
    assert.equal(battle.serverBreaks, published)
    assert.equal(battle.breakValues, values)
    context.arena_now_ms += 1000
    context.now++
    tickServerBreaks(context)
    assert.deepEqual(
        out.map((r) => [r.tarId, r.val.weak_state, r.val.val, r.attackerId]),
        [
            [recovering, 1, 368, '0'],
            [ending, 2, 7000, '0'],
            [ending, 0, 7000, '0'],
        ],
    )
    assert.deepEqual(Object.keys(battle.serverBreaks), [recovering, waiting])
    assert.equal(battle.serverBreaks[waiting], published[waiting])
    assert.equal(battle.breakValues[waiting], values[waiting])
    assert.equal(battle.breakValues[ending].weak_state, 0)
    assert.equal(published[recovering].value, 0)
    assert.equal(Object.keys(published).length, 4)
    assert.deepEqual(Object.keys(values), [waiting])
})
