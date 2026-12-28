import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'

test('a real accepted cultivation phase completion restores the table-defined interaction rest budget', () => {
    const f = permanentFixture('official-rest-phase-budget-current')
    try {
        f.unlock()
        f.start()
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.rest_interact_chance = 0
        })
        f.examination(1)
        assert.equal(f.g().cur_stage, 2)
        assert.equal(f.g().rest_interact_chance, f.tables.get('game_events_cul').find((r) => r.Id === 60001).diceamount)
    } finally {
        f.store.close()
    }
})
