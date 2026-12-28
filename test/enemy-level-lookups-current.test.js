import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { enemyDifficultyLevel, defaultMonsterLevel, worldEnemyBand } from '../src/enemy-level-lookups.js'
import { ErrorCode } from '../src/error-codes.js'

test('world enemy bands keep inclusive endpoints and reject overlaps only for the affected type and level', () => {
    const tables = new Tables(configuration().tables)
    const rows = tables.get('world_difficulty_drop')
    const original = rows.find((r) => r.monsterType === 3 && r.lowLevel === 6)
    let reads = 0
    const band = {
        ...original,
        get lowLevel() {
            reads++
            return original.lowLevel
        },
    }
    const local = rows.map((r) => (r === original ? band : r))
    tables.cache.set('world_difficulty_drop', local)
    assert.equal(worldEnemyBand(tables, 3, 6).drop, 201011)
    assert.equal(worldEnemyBand(tables, 3, 10).drop, 201011)
    const n = reads
    assert.equal(worldEnemyBand(tables, 3, 10), band)
    assert.equal(reads, n)
    assert.notEqual(worldEnemyBand(tables, 3, 11).drop, 201011)
    local.push({ ...original, lowLevel: 10 })
    assert.throws(() => worldEnemyBand(tables, 3, 10), { code: ErrorCode.GameConfig })
    assert.equal(worldEnemyBand(tables, 1, 10).drop, 20301)
    tables.cache.set('world_difficulty_drop', rows)
    assert.equal(worldEnemyBand(tables, 3, 10), original)
})

test('difficulty snapshot index preserves strict keys, first matches, live values and replaced snapshots', () => {
    const tables = new Tables(configuration().tables),
        row = tables.get('world_difficulty_obj_level')[0],
        first = { ...row, monsterLevel: 0 },
        second = { ...row, monsterLevel: 17 },
        lookup = () => enemyDifficultyLevel(tables, row.groupid, row.difficultLv, row.mapid)
    tables.cache.set('world_difficulty_obj_level', [first, second])
    assert.equal(lookup(), 0, 'first matching zero value is not replaced by a later duplicate')
    first.monsterLevel = 23
    assert.equal(lookup(), 23, 'only the search index is cached, not the row value')
    tables.cache.set('world_difficulty_obj_level', [second, first])
    assert.equal(lookup(), 17)
    tables.cache.set('world_difficulty_obj_level', [{ ...row, groupid: String(row.groupid), monsterLevel: 8 }, first])
    assert.equal(lookup(), 23)
    assert.equal(enemyDifficultyLevel(tables, String(row.groupid), row.difficultLv, row.mapid), 8)
    assert.equal(enemyDifficultyLevel(tables, NaN, row.difficultLv, row.mapid), undefined)
    tables.cache.set('world_difficulty_obj_level', [first, null])
    assert.equal(lookup(), 23, 'a later malformed row cannot newly block an earlier match')
    assert.throws(
        () => enemyDifficultyLevel(tables, -1, -1, -1),
        TypeError,
        'old malformed-row errors are not silently skipped',
    )
})

test('default level lookup retains first title, value conversion, fallback and table replacement', () => {
    const tables = new Tables(configuration().tables),
        row = tables.get('game').find((r) => r.title === 'DEFAULT_MONSTER_LEVEL'),
        first = { ...row, value: '4' },
        second = { ...row, value: '9' }
    tables.cache.set('game', [first, second, null])
    assert.equal(defaultMonsterLevel(tables), 4)
    first.value = '7'
    assert.equal(defaultMonsterLevel(tables), 7)
    tables.cache.set('game', [second, first])
    assert.equal(defaultMonsterLevel(tables), 9)
    tables.cache.set('game', [])
    assert.equal(defaultMonsterLevel(tables), 1)
    tables.cache.set('game', [null, second])
    assert.throws(() => defaultMonsterLevel(tables), TypeError)
})
