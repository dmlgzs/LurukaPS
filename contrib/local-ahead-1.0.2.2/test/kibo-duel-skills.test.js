import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { duelAreaUnlockedSkillIds, duelCommonSkillIds, duelConfiguredSkillIds } from '../src/kibo-duel-skills.js'

const source = (rows, find) => ({
    get(name) {
        assert(Object.hasOwn(rows, name), 'unexpected table ' + name)
        return rows[name]
    },
    find(name, id) {
        assert.equal(name, 'skill')
        return find?.(id)
    },
})

test('trainer skills come from the current common pool and each duel skillList', () => {
    const tables = source({
        game: [{ title: 'KIBO_DUEL_CHAR_COMMONSKILL_POOL', value: '11|12' }],
        kibo_duel: [{ id: 1, skillList: '12|13' }],
    })
    assert.deepEqual([...duelCommonSkillIds(tables)], [11, 12])
    assert.deepEqual(
        [...duelConfiguredSkillIds(tables)].sort((a, b) => a - b),
        [11, 12, 13],
    )
})

test('area level unlocks are resolved as client skill IDs and reject dangling references', () => {
    const rows = {
        kibo_duel_area_type: [{ Id: 1 }],
        kibo_duel_area_level: [
            { areaType: 1, level: 1, kiboDuelSkill: '' },
            { areaType: 1, level: 2, kiboDuelSkill: '21' },
        ],
    }
    assert.deepEqual(
        [
            ...duelAreaUnlockedSkillIds(
                source(rows, () => ({ id: 21 })),
                { kiboDuelAreas: { 1: { lvl: 1 } } },
            ),
        ],
        [],
    )
    assert.deepEqual(
        [
            ...duelAreaUnlockedSkillIds(
                source(rows, () => ({ id: 21 })),
                { kiboDuelAreas: { 1: { lvl: 2 } } },
            ),
        ],
        [21],
    )
    assert.throws(
        () =>
            duelAreaUnlockedSkillIds(
                source(rows, () => undefined),
                { kiboDuelAreas: { 1: { lvl: 2 } } },
            ),
        (error) => error.code === ErrorCode.GameConfig,
    )
})

test('a malformed common pool is a configuration error, not an empty pool', () => {
    const tables = source({ game: [{ title: 'KIBO_DUEL_CHAR_COMMONSKILL_POOL', value: '11|bad' }] })
    assert.throws(
        () => duelCommonSkillIds(tables),
        (error) => error.code === ErrorCode.GameConfig,
    )
})
