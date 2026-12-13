import test from 'node:test'
import assert from 'node:assert/strict'
import { combatBases } from '../src/combat-base-properties.js'
import { arenaBaseProperties } from '../src/npc-kibo-properties.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'

test('combat base conversion follows wire order, changed totals and table scope without retaining mutable drafts', () => {
    const tables = new Tables(configuration().tables)
    const totals = new Map([
        [1, 132500],
        [1001, 231],
        [2001, 12],
        [5, 123456],
        [6, 100],
        [110, 4170],
        [226, 1311],
    ])
    const fresh = () =>
        arenaBaseProperties(tables, {
            attrs: Array.from(totals, ([attr_id, value]) => ({ attr_id, attr_val: String(value) })),
        })
    const first = combatBases(tables, totals)
    assert.deepEqual(first, fresh())
    assert.equal(combatBases(tables, new Map(totals)), first)
    assert.throws(() => {
        first[1].extra = 123
    }, TypeError)
    assert.notEqual(combatBases(new Tables(configuration().tables), totals), first)
    totals.set(110, 9999)
    assert.deepEqual(combatBases(tables, totals), fresh())
    assert.notEqual(combatBases(tables, totals), first)
    totals.set(110, 4170)
    assert.equal(combatBases(tables, totals), first)
    assert.notEqual(combatBases(tables, new Map([...totals].reverse())), first)
    for (let i = 0; i < 32; i++) {
        totals.set(110, i)
        combatBases(tables, totals)
    }
    totals.set(110, 4170)
    assert.notEqual(combatBases(tables, totals), first)
})
