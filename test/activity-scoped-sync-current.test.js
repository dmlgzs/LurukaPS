import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'

test('10433 checks the requested cultivation without evaluating reward pages or advancing other activities', () => {
    const f = qualifiedGrowupFixture('cultivation-query-current')
    try {
        const catalog = f.game.activities,
            evaluate = catalog.finishConditionResult
        const prior = structuredClone(f.state().activities[60001])
        let checks = 0
        catalog.finishConditionResult = function (...args) {
            checks++
            return evaluate.apply(this, args)
        }
        const packets = f.call('ActivityGrowUpEventInfoReq', { activity_id: 60002 })
        const result = f.protocol.decode(f.protocol.byId.get(10433).rsp, packets.find((p) => p.id === 10433).payload)
        assert.equal(result.activity_id, 60002)
        assert.equal(result.event_id, 0)
        assert.equal(checks, 0)
        assert.deepEqual(f.state().activities[60001], prior)
        assert(!packets.some((p) => p.id === 10400 || p.id === 10772))
    } finally {
        f.store.close()
    }
})
