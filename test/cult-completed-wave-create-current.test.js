import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('11234 drains the native late four-member third-wave request after examination201 has already completed', () => {
    const f = permanentFixture('cult-completed-wave-create')
    try {
        f.unlock()
        f.start()
        f.atTrial(2, 248)
        f.store.transact(f.session.id, 0, (state) => {
            const g = state.activities[60001].growup
            // Trusted prior-examination receipt is only this fixture's
            // phase2 prerequisite; do not replay phase1 raising/combat.
            g.trails = [{ trail_id: 101, star: 2, score: '4500', rate: 10000, guid: g.guid }]
        })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 201 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        // Three real accepted death batches for this one examination only;
        // no raising days, prior examination or main story replayed.
        f.kill()
        f.kill()
        f.kill()
        const before = f.state(),
            run = before.cultTrial,
            monsters = before.worldObjects[`${run.map_id}:7`].expand_data.battle_group.monsters,
            request = { objs: [1, 0, 2, 3].map((index) => monsters[index].uid) }
        assert.equal(monsters.length, 4)
        assert.equal(run.completed_waves, 3)
        assert.equal(run.battle_complete, true)
        assert(monsters.every((monster) => monster.hp === 0))
        const frames = f.call('TryCreateWorldObj', request)
        assert.deepEqual(f.decode(frames, 'CSProtoTryCreateWorldObj').objs, [])
        assert.equal(f.state().cultTrial.completed_waves, 3)
        assert.equal(f.state().cultTrial.score, run.score)
        assert.deepEqual(f.state().worldObjects[`${run.map_id}:7`], before.worldObjects[`${run.map_id}:7`])
        assert(monsters.every((m) => f.state().combat.entities[m.uid].hp === 0))
        const invalid = ((3n << 56n) | (4n << 32n) | 7n).toString()
        assert.throws(() => f.call('TryCreateWorldObj', { objs: [invalid] }), { code: ErrorCode.InvalidTarget })
    } finally {
        f.store.close()
    }
})
