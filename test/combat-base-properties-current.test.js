import { enemyBreakBases } from '../src/combat-break-properties.js'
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

test('enemy Break keeps the original float rounding and invalidates either input even on a reused growth row', () => {
    const base = { baseAttribute: '1#1.7|5#3.1|110#27.77' }
    const growth = { baseAttribute: '1#7.3|5#7|110#2.3' }
    const a = enemyBreakBases(base, growth)
    assert.equal(a, enemyBreakBases(base, growth))
    assert.equal(a[1].base, Math.fround(Math.fround(1.7 * 7.3) / 10000))
    assert.equal(a[110].base, Math.fround(27.77 * 2.3))
    assert.throws(() => {
        a[1].base = 0
    }, TypeError)
    base.baseAttribute = '1#2'
    const b = enemyBreakBases(base, growth)
    assert.equal(b[1].base, Math.fround(Math.fround(2 * 7.3) / 10000))
    assert(!b[110])
    growth.baseAttribute = '1#3'
    assert.equal(enemyBreakBases(base, growth)[1].base, Math.fround(6 / 10000))
    growth.baseAttribute = '1#bad'
    assert.throws(() => enemyBreakBases(base, growth), /Invalid attribute pair/)
})
