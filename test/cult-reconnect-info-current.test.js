import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'

test('cult9505 preserves real loading/start, elapsed time, waves and victory when the current client reconnects', () => {
    const name = 'cult-reconnect-info-current',
        f = permanentFixture(name)
    let now = 1800000000
    f.game.clock = () => now
    const info = (packets) => f.decode(packets, 'CSProtoCampaignInfoSync'),
        reconnect = () => {
            const next = {},
                p = f.protocol.byName.get('CSProtoEnterGame'),
                packets = f.game.dispatch(next, {
                    id: p.id,
                    seq: 1,
                    payload: f.protocol.encode(p.req, { open_id: name, reconnect: true }),
                })
            Object.assign(f.session, next)
            return packets
        }
    try {
        f.unlock()
        f.start()
        f.atTrial(1)
        const initial = info(f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 }))
        assert.equal(initial.real_start_time ?? 0, 0, 'scene entry is not the real combat start')
        assert.equal(initial.total_elapse_time, '0')
        now += 9
        const loaded = info(f.call('MultiCampaignPlayerLoaded'))
        assert.equal(loaded.real_start_time, now)
        assert.equal(loaded.waves, 1)
        assert.equal(loaded.total_elapse_time, '0')
        now += 12
        const before = f.state(),
            restored = info(reconnect())
        assert.equal(restored.status, 2)
        assert.equal(restored.real_start_time, loaded.real_start_time)
        assert.equal(restored.waves, 1)
        assert.equal(restored.total_elapse_time, '12', 'native reconnect subtracts elapsed seconds from its limit')
        assert.deepEqual(f.state().combat.entities, before.combat.entities)
        const readyAgain = info(f.call('MultiCampaignPlayerLoaded'))
        assert.equal(readyAgain.real_start_time, loaded.real_start_time)
        assert.equal(readyAgain.total_elapse_time, '12')
        for (let batch = 0; !f.state().cultTrial.battle_complete && batch < 32; batch++) f.kill()
        const completedState = f.state(),
            completed = completedState.cultTrial
        assert(completed.battle_complete && completed.status === 3)
        now += 100
        const won = info(reconnect())
        assert.equal(won.status, 3, 'reconnect does not turn a won result back into START')
        assert.equal(won.star, completed.star_mask)
        assert.equal(won.waves, completed.current_wave)
        assert.equal(won.end_time, completed.end_time)
        assert.equal(won.total_elapse_time, '12', 'completed elapsed time does not grow while disconnected')
        const after = f.state()
        assert.equal(after.cultTrial.real_start_time, completed.real_start_time)
        assert.equal(after.cultTrial.end_time, completed.end_time)
        assert.deepEqual(
            after.combat.entities,
            completedState.combat.entities,
            'reconnect does not recreate defeated actors',
        )
    } finally {
        f.store.close()
    }
})
