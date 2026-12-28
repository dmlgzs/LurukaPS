import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { achievementCatalogue, observeAchievements, notifyEnemyBreakAchievements } from '../src/achievements.js'

test('source notification includes a supported composite and bounded selection retains table order without visiting unrelated goals', () => {
    let added
    const f = achievementFixture('achievement-source-index-current', ':memory:', {
        prepareTables(tables) {
            const rows = tables.get('achievement'),
                template = rows.find((row) => row.finishCondition.startsWith('13086#0#'))
            added = Math.max(...rows.map((row) => row.id)) + 100
            // Private table fixture: exercise the supported condition grammar,
            // without adding an invented goal to the external current tables.
            tables.cache.set('achievement', [
                ...rows,
                {
                    ...template,
                    id: added,
                    firstAchi: added,
                    nextAchi: 0,
                    nextAchi_id: 0,
                    param: 1,
                    finishCondition: '(13086#0#1)||(13086#0#1)',
                },
            ])
            tables.indices.delete('achievement')
        },
    })
    try {
        const model = achievementCatalogue(f.tables)
        assert(model.rules.get(added).supported)
        assert.equal(model.rules.get(added).tokens, null)
        assert(model.bySource.get('enemy-break').has(added))
        const packets = []
        f.store.transact(f.session.id, 1800000000, (state) => {
            state.enemyBreakProgress = { version: 1, revision: 1, count: '1' }
            const before = structuredClone(state.achievements.entries)
            notifyEnemyBreakAchievements({
                tables: f.tables,
                state,
                now: 1800000000,
                pushBefore(name, value) {
                    packets.push(f.game.packet(name, value))
                },
            })
            assert(state.achievements.entries[added]?.finishTime > 0, 'same-source OR expressions must be notified too')
            for (const [id, value] of Object.entries(before))
                if (!model.bySource.get('enemy-break').has(Number(id)))
                    assert.deepEqual(state.achievements.entries[id], value)
        })
        const schema = f.protocol.byName.get('CSProtoAchievementSync'),
            packet = packets.find((p) => p.id === schema.id),
            data = f.protocol.decode(schema.rsp, packet.payload)
        assert.deepEqual(data.groups ?? [], [])
        assert.equal(data.achievements.find((row) => row.id === added).count[0], 1)
        const originalRows = model.rows.filter((row) => row.finishCondition.startsWith('13086#0#')),
            state = structuredClone(f.state()),
            selection = new Set([added, ...originalRows.toReversed().map((row) => row.id), added + 1]),
            visited = []
        selection.has = function (id) {
            visited.push(id)
            return Set.prototype.has.call(this, id)
        }
        state.enemyBreakProgress = {
            version: 1,
            revision: 2,
            count: String(Math.max(...originalRows.map((row) => row.param))),
        }
        const changed = observeAchievements(f.tables, state, 1800000001, selection)
        assert.deepEqual(
            changed,
            originalRows.map((row) => row.id),
            'table order is preserved even for reverse selection and unknown IDs',
        )
        assert(
            visited.length <= selection.size,
            `local observation visited ${visited.length} rows for ${selection.size} selected IDs`,
        )
        console.info(
            '[achievement-scope-budget]',
            JSON.stringify({ totalRows: model.rows.length, selectedIds: selection.size, visitedRows: visited.length }),
        )
        assert.deepEqual(observeAchievements(f.tables, state, 1800000001, new Set()), [])
    } finally {
        f.store.close()
    }
})
