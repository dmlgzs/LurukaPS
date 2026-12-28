import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementSnapshot, observeAchievements, achievementPoints } from '../src/achievements.js'
import { petModelFixture } from './pet-model-fixture.js'

test('completed 9900 combo counts retain actual first peaks without inflating points or overwriting history', () => {
    const f = petModelFixture('combo-actual-finish')
    try {
        const state = structuredClone(f.state()),
            now = 1800000000
        const ids = [5030043, 5030046]
        const before = achievementPoints(f.tables, state)
        state.comboProgress = { version: 1, revision: 1, maxCount: 172, maxDamage: '63960' }
        assert.deepEqual(observeAchievements(f.tables, state, now, new Set(ids)), ids)
        const points = ids.reduce((sum, id) => sum + f.tables.find('achievement', id).achPoint, 0)
        assert.equal(achievementPoints(f.tables, state), before + points)
        assert.deepEqual(
            ids.map((id) => state.achievements.entries[id].value),
            [100, 50000],
        )
        state.comboProgress = { version: 1, revision: 2, maxCount: 621, maxDamage: '205346' }
        const wire = achievementSnapshot(f.tables, state, now + 10, ids)
        assert.deepEqual(
            wire.achievements.map((row) => row.count),
            [[172], [63960]],
        )
        assert(wire.achievements.every((row) => row.finish_time === String(now)))
    } finally {
        f.store.close()
    }
})

test('9900 keeps each alternative in table order, never sums OR and freezes the first winning snapshot', () => {
    const f = petModelFixture('achievement-or-leaves')
    try {
        const now = 1800000000,
            id = 5030018,
            next = 5030019
        const state = structuredClone(f.state())
        const setCounts = (a, b) => {
            state.heroSkillUseProgress = { version: 1, counts: { 22: String(a), 8: String(b) } }
        }
        const read = () => achievementSnapshot(f.tables, state, now, [id, next]).achievements
        setCounts(76, 99)
        const [before] = read()
        assert.deepEqual(before.count, [76, 99])
        assert.equal(before.finish_time, '0')
        assert.equal(before.is_reward, false)
        assert.equal(state.achievements.entries[id].value, 99)
        setCounts(77, 99)
        assert.deepEqual(observeAchievements(f.tables, state, now, new Set([id])), [id])
        assert.deepEqual(read()[0].count, [77, 99])
        setCounts(77, 100)
        const [completed] = read()
        assert.equal(completed.finish_time, String(now))
        assert.equal(completed.is_reward, true)
        assert.equal(state.achievements.entries[id].claimed, false)
        assert.deepEqual(completed.sub_ach_id, [id])
        assert.deepEqual(completed.sub_ach_fini_time, [String(now)])
        setCounts(228, 365)
        const [first, second] = read()
        assert.deepEqual(first.count, [77, 100])
        assert.deepEqual(second.count, [228, 365])
        assert.equal(state.achievements.entries[next].value, 365)
        assert.equal(second.finish_time, '0')
        state.achievements.entries[id] = { value: 100, finishTime: now, claimed: true }
        assert.deepEqual(read()[0].count, [100])
    } finally {
        f.store.close()
    }
})
