import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue, notifyCultRankAchievements } from '../src/achievements.js'
import { withCultRankSource } from '../src/cult-rank-context.js'
import { cultRankModel, cultRankPeriod } from '../src/cult-rank-progress.js'

test('rank notification selects rank leaves inside mixed expressions without observing unrelated cultivation facts', () => {
    let added
    const f = achievementFixture('cult-rank-notification-index', ':memory:', {
        prepareTables(tables) {
            const rows = tables.get('achievement'),
                template = rows.find((row) => row.id === 4040004),
                alternative = rows
                    .filter((row) => row.finishCondition.startsWith('12036#'))
                    .toSorted((a, b) => b.param - a.param)[0]
            added = Math.max(...rows.map((row) => row.id)) + 200
            tables.cache.set('achievement', [
                ...rows,
                {
                    ...template,
                    id: added,
                    firstAchi: added,
                    nextAchi: 0,
                    nextAchi_id: 0,
                    finishCondition: '(' + template.finishCondition + ')||(' + alternative.finishCondition + ')',
                },
            ])
            tables.indices.delete('achievement')
        },
    })
    try {
        const model = achievementCatalogue(f.tables),
            state = structuredClone(f.state()),
            baseline = structuredClone(state.achievements.entries),
            packets = []
        assert(model.rules.get(added).supported)
        assert.equal(model.rules.get(added).cultivation, null, 'mixed expressions are not homogeneous cultivation tags')
        // This unrelated invalid book must not be read by a ranking event.
        state.activities ??= {}
        state.activities[60001] ??= {}
        state.activities[60001].growup = { end_data: { complete_end: 'not-an-ending-book' } }
        const period = cultRankPeriod(60001, 1800000000),
            score = String(cultRankModel(f.tables, 60001).boundary.needscore)
        // A real current-period entrant is still required before a global
        // rank projection can establish a tighter-than-boundary cutoff.
        state.cultRankProgress = {
            version: 1,
            periods: {
                [period.period_key]: {
                    ...period,
                    best_score: score,
                    last_score: score,
                    last_instance: 1,
                    last_time: 1800000000,
                },
            },
        }
        state.cultRankRevision = 1
        let reads = 0
        const reader = () => {
                reads++
                return { qualification: 500 }
            },
            context = {
                tables: f.tables,
                state,
                now: 1800000000,
                pushBefore(name, value) {
                    packets.push(f.game.packet(name, value))
                },
            }
        withCultRankSource(reader, () => notifyCultRankAchievements(context))
        assert(
            state.achievements.entries[4040004]?.finishTime > 0,
            'the qualified scalar ranking source is established',
        )
        assert(
            state.achievements.entries[added]?.finishTime > 0,
            'rank leaves inside supported OR expressions must receive the event',
        )
        const indexed = model.bySource.get('cult-rank')
        assert.deepEqual([...indexed], [4040004, added])
        assert.equal(
            model.rules.get(4040004).sourceKey,
            'cultivation',
            'evaluation source and historical tags stay unchanged',
        )
        assert.equal(reads, 1, 'scalar and mixed programs share one ranking projection in this event')
        for (const [id, value] of Object.entries(baseline))
            if (!indexed.has(Number(id))) assert.deepEqual(state.achievements.entries[id], value)
        const schema = f.protocol.byName.get('CSProtoAchievementSync'),
            wire = f.protocol.decode(schema.rsp, packets.find((p) => p.id === schema.id).payload)
        assert.deepEqual(
            wire.achievements.map((row) => row.id),
            [4040004, added],
        )
        assert(wire.achievements.every((row) => row.count[0] === 1 && BigInt(row.finish_time) > 0n))
        const count = packets.length
        withCultRankSource(reader, () => notifyCultRankAchievements(context))
        assert.equal(packets.length, count, 'unchanged earned goals do not repeat notifications')
        assert.deepEqual(
            f.state().achievements.entries,
            baseline,
            'the private projection does not mutate stored account facts',
        )
    } finally {
        f.store.close()
    }
})
