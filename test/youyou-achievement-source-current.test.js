import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { acceptAchievementSources, markAchievementSource } from '../src/dirty-rows.js'
import { notifyAchievements } from '../src/achievements.js'

test('unrelated combat observation skips a warm Youyou counter while an accepted amount still updates its goal', () => {
    const f = petModelFixture('youyou-achievement-source-current')
    try {
        const state = structuredClone(f.state()),
            now = 1800000000,
            packets = []
        let reads = 0,
            ledger
        Object.defineProperty(state, 'youyouHeavyHitProgress', {
            enumerable: true,
            configurable: true,
            get() {
                reads++
                return ledger
            },
        })
        const context = {
            state,
            tables: f.tables,
            now,
            pushBefore(name, value) {
                packets.push({ name, value })
            },
        }
        acceptAchievementSources(state, f.tables, now, new Map())
        notifyAchievements(context, [], true)
        assert.equal(reads, 0, 'an unrelated warm combat pass must not evaluate the heavy-hit source')
        ledger = {
            version: 1,
            ownerId: state.player.basic_info.id,
            condition: 16058,
            heroId: 101003,
            total: '1',
            revision: 1,
            noticeRevision: 0,
        }
        // Same source marker emitted by createCharacterAmountProgress on a real accepted hit.
        markAchievementSource(state, 'youyouHeavyHitProgress')
        notifyAchievements(context, [], true)
        assert(reads > 0, 'the changed ledger must remain observable through the shared engine')
        assert.equal(state.achievements.entries[5030057].value, 1)
        assert(
            packets.some(
                (p) =>
                    p.name === 'CSProtoAchievementSync' &&
                    p.value.achievements.some((r) => r.id === 5030057 && r.count[0] === 1),
            ),
        )
        reads = 0
        notifyAchievements(context, [], true)
        assert.equal(reads, 0, 'a successful observation clears its source without suppressing future changes')
    } finally {
        f.store.close()
    }
})
