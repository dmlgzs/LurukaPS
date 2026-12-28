import test from 'node:test'
import assert from 'node:assert/strict'
import { selectNpcArenaKeyCandidate } from '../src/npc-arena-key-selection.js'
import { ErrorCode } from '../src/error-codes.js'

const candidate = (source_guid, formation_index, original_cost, arena_cost, grade) => ({
    source_guid,
    formation_index,
    original_cost,
    arena_cost,
    grade,
})

test('arena KEY costs precede numeric grade and equal scores use the formation position', () => {
    const rows = [
        candidate('18446744073709551615', 7, 4, 3, 10609),
        candidate('144158173595247090', 6, 4, 3, 10609),
        candidate('144158190775116274', 2, 4, 2, 99999),
        candidate('144158207954985458', 1, 3, 3, 99999),
    ]
    const before = structuredClone(rows)
    assert.equal(selectNpcArenaKeyCandidate(rows).candidate, rows[1])
    assert.deepEqual(rows, before)
    const tiedCosts = [candidate('1', 0, 3, 3, 10509), candidate('2', 7, 3, 3, 10609)]
    assert.equal(selectNpcArenaKeyCandidate(tiedCosts).candidate.source_guid, '2')
})

test('arena KEY reports unknown competing scores and keeps a unique cost winner usable', () => {
    const unknown = candidate('1', 0, 3, 3, null),
        known = candidate('2', 1, 3, 3, 9064)
    const missing = selectNpcArenaKeyCandidate([known, unknown])
    assert.equal(missing.kind, 'missing-score')
    assert.deepEqual(missing.missing, [unknown])
    assert.equal(selectNpcArenaKeyCandidate([unknown, candidate('3', 2, 2, 2)]).candidate, unknown)
    assert.equal(selectNpcArenaKeyCandidate([candidate('4', 4, 3, 3, 0)]).candidate.grade, 0)
    assert.equal(selectNpcArenaKeyCandidate([]).kind, 'empty')
})

test('arena KEY rejects damaged values or duplicate bindings using the named configuration error', () => {
    const valid = candidate('144158173595247090', 0, 3, 3, 10609)
    for (const rows of [[{ ...valid, grade: NaN }], [valid, { ...valid, source_guid: '2' }]])
        assert.throws(
            () => selectNpcArenaKeyCandidate(rows),
            (error) => error.code === ErrorCode.GameConfig,
        )
})
