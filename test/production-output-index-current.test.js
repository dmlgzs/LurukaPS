import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { observeAchievements } from '../src/achievements.js'
import { ErrorCode } from '../src/error-codes.js'

test('current production selectors share one validated history per observation without mixing recipe, item and variety counts', () => {
    const tables = new Tables(configuration().tables)
    const selection = new Set(
        tables
            .get('achievement')
            .filter((row) => [12018, 15021, 12210].includes(Number(row.finishCondition.split('#')[0])))
            .map((row) => row.id),
    )
    let scans = 0
    const rows = {
        '2:25:500370': 1,
        '2:3:1000001': 7,
        '2:3:1000008': 9,
        '2:3:1810001': 6,
        '10:3:9000101': 4,
        '10:3:9000102': 1,
        '10:3:9002901': 0,
        '2:3:9002901': 32,
    }
    const counts = new Proxy(rows, {
        ownKeys(target) {
            scans++
            return Reflect.ownKeys(target)
        },
    })
    const state = { home: { productionProgress: { version: 1, counts } } }
    const observe = () => observeAchievements(tables, state, 1800000000, selection)
    observe()
    const entries = state.achievements.entries
    assert.equal(scans, 1)
    assert.equal(entries[2020001].value, 1)
    assert.equal(entries[2020002].value, 1)
    assert.equal(entries[2020012].value, 16)
    assert.equal(entries[2020015].value, 4)
    assert.equal(entries[2020020].value, 1)
    rows['10:3:9002901'] = 3
    observe()
    assert.equal(scans, 2)
    assert.equal(state.achievements.entries[2020017].value, 3)
    assert.equal(state.achievements.entries[2020020].value, 2)
    rows['02:3:350000'] = 1
    assert.throws(observe, { code: ErrorCode.GameConfig })
})
