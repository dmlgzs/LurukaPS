import test from 'node:test'
import assert from 'node:assert/strict'
import {
    forkCombatJournal,
    damageRecord,
    writeDamageRecord,
    sealDamageJournal,
    ownDamageRecord,
} from '../src/damage-journal.js'
import { observeServerBreakElement } from '../src/combat-break.js'
import { boundedSet } from '../src/combat-state.js'

test('sealed record replacement invalidates only its writable block and isolates both forks', () => {
    const key = String(5000000000)
    const rows = Object.fromEntries(
        Array.from({ length: 128 }, (_, i) => [String(5000000000 + i), ownDamageRecord({ snapshot: {}, n: i })]),
    )
    const parent = forkCombatJournal({ breakDamageElements: rows })
    const before = sealDamageJournal(parent)
    const next = { snapshot: { actor: { hp: 4 } }, n: 10 }
    writeDamageRecord(parent, key, next)
    const child = forkCombatJournal(parent)
    writeDamageRecord(parent, key, ownDamageRecord({ snapshot: {}, n: 11 }))
    const saved = sealDamageJournal(child)
    next.snapshot.actor.hp = 0
    assert.equal(damageRecord(before, key).n, 0)
    assert.equal(damageRecord(parent, key).n, 11)
    assert.equal(damageRecord(saved, key).snapshot.actor.hp, 4)
    assert.equal(damageRecord(before, String(5000000100)), damageRecord(saved, String(5000000100)))
})
test('fast combat retains blocks without materializing or publishing failed hits', () => {
    const flat = {
        breakDamageElements: Object.fromEntries(
            Array.from({ length: 128 }, (_, i) => [String(5000000000 + i), { value: i }]),
        ),
    }
    assert.equal(forkCombatJournal(flat, true).breakDamageElements, flat.breakDamageElements)
    const active = forkCombatJournal(flat)
    const fast = forkCombatJournal(active, true)
    assert.equal(typeof Object.getOwnPropertyDescriptor(fast, 'breakDamageElements').get, 'function')
    const failed = forkCombatJournal(fast)
    observeServerBreakElement(
        { state: { combat: failed }, now: 10 },
        { op: 2, uniqueId: '5000000000', tar_id: '1', buff: { cfg_id: 108001062 } },
    )
    assert.deepEqual(damageRecord(fast, '5000000000'), { value: 0 })
    assert.deepEqual(fast.breakDamageElements, flat.breakDamageElements)
})
test('legacy flat history forks across blocks and serializes in FIFO order without leaking rejected edits', () => {
    const key = (i) => String(4294967295 + i)
    const target = '216172782113783850'
    const source = {
        breakDamageElements: Object.fromEntries(
            Array.from({ length: 2048 }, (_, i) => [key(i), { target, config_id: 108001062 }]),
        ),
    }
    const expected = structuredClone(source.breakDamageElements)
    const apply = (c, id, op = 1) =>
        observeServerBreakElement(c, {
            uniqueId: id,
            tar_id: target,
            op,
            buff: { cfg_id: 108001062, attacker_id: '1', source_id: '1', from_params: 10800112 },
        })
    const context = (battle) => ({ state: { combat: forkCombatJournal(battle) }, now: 10 })
    let prior = source
    for (let batch = 0; batch < 18; batch++) {
        const c = context(prior),
            next = c.state.combat
        for (let i = 0; i < 71; i++) {
            const id = key(2048 + batch * 71 + i)
            apply(c, id)
            assert(!damageRecord(prior, id))
            const row = damageRecord(next, id)
            assert.equal(row.target, target)
            boundedSet(expected, id, row, 2048)
        }
        const middle = key(1800)
        apply(c, middle, 2)
        expected[middle] = { ...expected[middle], ended_at: 10 }
        const discarded = context(next)
        apply(discarded, key(10000))
        apply(discarded, key(1900), 2)
        assert(!damageRecord(next, key(10000)))
        assert.equal(damageRecord(next, key(1900)).ended_at, undefined)
        prior = next
    }
    assert.equal(source.breakDamageElements[key(1800)].ended_at, undefined)
    const mixed = context(prior)
    apply(mixed, '7')
    apply(mixed, key(11000))
    assert(!damageRecord(mixed.state.combat, '7'))
    assert.deepEqual(structuredClone(prior).breakDamageElements, expected)
    assert.deepEqual(Object.keys(prior.breakDamageElements), Object.keys(expected))
    assert.equal(JSON.stringify(prior), JSON.stringify({ breakDamageElements: expected }))
    const reopened = context(JSON.parse(JSON.stringify(prior)))
    assert.equal(damageRecord(reopened.state.combat, key(1800)).ended_at, 10)
    reopened.state.combat.breakDamageElements = {}
    assert(!damageRecord(reopened.state.combat, key(1800)))
})
