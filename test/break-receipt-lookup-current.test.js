import assert from 'node:assert/strict'
import test from 'node:test'
import {
    endDamageRecord,
    forkCombatJournal,
    ownDamageRecord,
    recordBreakReceipt,
    reusableDamageRecord,
} from '../src/damage-journal.js'

const key = (i) => JSON.stringify([4, 1, '216172782113984315', String(1000 + i), i])
const stored = (battle) => Object.keys(structuredClone(battle).serverBreakHurtReceipts)

test('receipts are recognised across forks, rollback and eviction', () => {
    let base = { serverBreakHurtReceipts: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [key(i), true])) }
    base = forkCombatJournal(base)
    assert.equal(recordBreakReceipt(base, key(3)), false)
    assert.equal(recordBreakReceipt(base, key(80)), true)
    // A failed report wrote to its own fork only; its receipt stays usable.
    const failed = forkCombatJournal(base)
    assert.equal(recordBreakReceipt(failed, key(81)), true)
    const next = forkCombatJournal(base)
    assert.equal(recordBreakReceipt(next, key(81)), true)
    assert.equal(recordBreakReceipt(next, key(81)), false)
    assert.equal(recordBreakReceipt(next, key(80)), false)
    let battle = next
    for (let i = 82; i < 6000; i++) {
        if (i % 7 === 0) battle = forkCombatJournal(battle)
        assert.equal(recordBreakReceipt(battle, key(i)), true)
        assert.equal(recordBreakReceipt(battle, key(i - 1)), false)
    }
    assert.equal(recordBreakReceipt(battle, key(5999)), false)
    const kept = stored(battle)
    assert.equal(kept.length, 2048)
    assert.equal(kept.at(-1), key(5999))
})

test('a damage record is reusable only when it holds no editable value', () => {
    const plain = ownDamageRecord({ config_id: 1, target: '2', source: null, snapshot: {} })
    assert(reusableDamageRecord(plain) && Object.isFrozen(plain) && Object.isFrozen(plain.snapshot))
    const ended = endDamageRecord(plain, 9)
    assert.deepEqual(ended, { config_id: 1, target: '2', source: null, snapshot: {}, ended_at: 9 })
    assert(reusableDamageRecord(ended) && Object.isFrozen(ended))
    for (const row of [
        { config_id: 1, snapshot: { 5: { level: 1 } } },
        { config_id: 1, snapshot: {}, extra: {} },
    ]) {
        assert.equal(reusableDamageRecord(ownDamageRecord(row)), false)
        assert.equal(Object.isFrozen(row), false)
        assert.equal(reusableDamageRecord(endDamageRecord(row, 1)), false)
    }
    // Neither a copy nor a loaded save inherits the mark.
    assert.equal(reusableDamageRecord({ ...plain }), false)
    assert.equal(reusableDamageRecord(structuredClone(plain)), false)
    assert.deepEqual(Reflect.ownKeys(plain), ['config_id', 'target', 'source', 'snapshot'])
})
