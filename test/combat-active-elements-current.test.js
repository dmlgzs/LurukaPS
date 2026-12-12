import test from 'node:test'
import assert from 'node:assert/strict'
import { canBreakTarget, observeServerBreakElement } from '../src/combat-break.js'
import { hitSpFixture } from './combat-hit-sp-fixture.js'

test('a new blocker invalidates a clean report and remains target-specific until removal', () => {
    const battle = { elements: {} },
        c = { state: { combat: battle } },
        id = '216172782113984764',
        blocked = { op: 1, uniqueId: '9', tar_id: id, buff: { cfg_id: 600079 } }
    assert(canBreakTarget(c, id))
    battle.elements['9'] = blocked
    observeServerBreakElement(c, blocked)
    assert(!canBreakTarget(c, id))
    assert(canBreakTarget(c, 'other'))
    delete battle.elements['9']
    observeServerBreakElement(c, { op: 2, uniqueId: '9', tar_id: id }, blocked)
    assert(canBreakTarget(c, id))
    battle.elements = { 9: blocked }
    assert(!canBreakTarget(c, id))
})

test('10705 handles duplicate adds, removal and integer-key eviction at the active element cap', () => {
    const f = hitSpFixture('active-element-cap')
    try {
        const target = f.targets[0],
            old = Array.from({ length: 2047 }, (_, i) => String(9007199254740993n + BigInt(i)))
        f.store.transact(f.account, 0, (s) => {
            s.combat.elements = Object.fromEntries(
                old.map((uniqueId) => [uniqueId, { uniqueId, tar_id: target, buff: { cfg_id: 532043002 } }]),
            )
        })
        const ids = [target, '532043002', '7', '9007199254750001', '9007199254750002', old[1]]
        const row = (slot, op = 1) => ({
            element_info: {
                op,
                tar_id: '1',
                uniqueId: String(slot),
                ...(op === 1 ? { buff: { cfg_id: 2, begin_time: '0' } } : {}),
            },
        })
        f.call('BattleInfoReduce', {
            base_time: String(f.time()),
            uint64_dic: ids,
            battle_info: [row(3), row(3), row(6, 2), row(4), row(5)],
        })
        assert.deepEqual(Object.keys(f.state().combat.elements), [old[0], ...old.slice(2), ids[3], ids[4]])
    } finally {
        f.close()
    }
})
