import assert from 'node:assert/strict'
import test from 'node:test'
import { collectionDropIds } from '../src/collection-drop.js'
import {
    effectRecord,
    forkCombatJournal,
    heldEffects,
    recordBreakReceipt,
    savedEffects,
    writeEffect,
} from '../src/damage-journal.js'
import { freezeData } from '../src/plain-data.js'
import { queryDraft } from '../src/query-draft.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { currentWorldPointCatalogue } from '../src/world-point-catalogue.js'
import { worldPointCompletionSignature } from '../src/world-point-completion-progress.js'

const id = (i) => String(5000000000 + i),
    receipt = (i) => JSON.stringify([4, i]),
    rows = (n, key, value) => Object.fromEntries(Array.from({ length: n }, (_, i) => [key(i), value(i)]))
const battle = () =>
    forkCombatJournal(
        {
            report_count: 1,
            elements: rows(100, id, (i) => ({ op: 1, tar_id: String(i) })),
            entities: { 1: { hp: 1 } },
            serverBreakHurtReceipts: rows(90, receipt, () => true),
        },
        false,
        true,
    )
const lazy = (combat, field) => !!Object.getOwnPropertyDescriptor(combat, field).get

test('saving an ordinary request leaves the hit history of the live battle in blocks', () => {
    const base = { player: {}, combat: battle() },
        expected = structuredClone({ ...battle() })
    const draft = queryDraft(base, true, true)
    draft.state.combat.entities[1].hp = 2
    const image = draft.projection()
    for (const field of ['elements', 'serverBreakHurtReceipts']) {
        assert(lazy(base.combat, field), field)
        assert(lazy(image.combat, field), field)
    }
    assert.deepEqual(Object.keys(image.combat), Object.keys(expected))
    assert(heldEffects(savedEffects(image.combat)))
    // Both sides keep private blocks from here on.
    writeEffect(base.combat, id(5), { op: 9 }, {})
    recordBreakReceipt(base.combat, receipt(500))
    writeEffect(image.combat, id(6), undefined, {})
    assert.deepEqual(effectRecord(image.combat, id(5)), { op: 1, tar_id: '5' })
    assert.deepEqual(effectRecord(base.combat, id(6)), { op: 1, tar_id: '6' })
    assert.equal(Object.hasOwn(image.combat.serverBreakHurtReceipts, receipt(500)), false)
    assert.equal(base.combat.serverBreakHurtReceipts[receipt(500)], true)
    delete expected.elements[id(6)]
    assert.deepEqual({ ...image.combat }, { ...expected, entities: { 1: { hp: 2 } } })
})

test('an opened or replaced history is saved as the request left it', () => {
    const base = { player: {}, combat: battle() }
    const opened = queryDraft(base, true, true)
    opened.state.combat.elements[id(1)].op = 7
    assert.equal(opened.projection().combat.elements[id(1)].op, 7)
    const replaced = queryDraft(base, true, true)
    replaced.state.combat.elements = {}
    assert.deepEqual(replaced.projection().combat.elements, {})
    const small = queryDraft({ player: {}, combat: { elements: { a: { op: 1 } } } }, true, true)
    void small.state.combat
    assert.deepEqual(small.projection().combat.elements, { a: { op: 1 } })
})

test('a point signature follows the list it was computed from', () => {
    const tables = new Tables(configuration().tables),
        sign = (points) => worldPointCompletionSignature(tables, { world: { points } }),
        none = sign([]),
        point = currentWorldPointCatalogue(tables).bindings.map((row) => row.pointId)
    const open = [],
        sealed = Object.freeze([])
    assert.equal(sign(sealed), none)
    assert.equal(sign(sealed), none)
    open.push(...point)
    const all = sign(open)
    assert.notEqual(all, none)
    assert.equal(sign(Object.freeze([...open])), all)
    // An editable list is never remembered.
    open.length = 0
    assert.equal(sign(open), none)
    assert.throws(() => sign(Object.freeze([-1])), /Malformed unlocked point/)
    assert.throws(() => sign(freezeData(['1'])), /Malformed unlocked point/)
})

test('drop candidates are checked again when their row changes', () => {
    const tables = { find: (_, key) => key < 10 },
        drop = { id: 1, itemType: 3, itemId: '4|5' }
    assert.deepEqual(collectionDropIds(tables, drop), [4, 5])
    assert.equal(collectionDropIds(tables, drop), collectionDropIds(tables, drop))
    drop.itemId = '4|50'
    assert.throws(() => collectionDropIds(tables, drop), /candidate configuration is missing/)
    drop.itemId = '6'
    assert.deepEqual(collectionDropIds(tables, drop), [6])
    assert.throws(() => collectionDropIds({ find: () => null }, drop), /candidate configuration is missing/)
})
