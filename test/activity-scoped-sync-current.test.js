import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'

test('10438 and 10413 publish only the current event with its rewards and changed wallet, and refresh on day change', () => {
    const f = qualifiedGrowupFixture('cultivation-one-activity')
    try {
        const catalog = f.game.activities,
            evaluate = catalog.finishConditionResult
        const evaluated = []
        catalog.finishConditionResult = function (...args) {
            evaluated.push(args[2])
            return evaluate.apply(this, args)
        }
        const read = (packets) => {
            const rows = packets.filter((p) => p.id === 10400)
            assert.equal(rows.length, 1)
            return f.protocol.decode(f.protocol.byId.get(10400).rsp, rows[0].payload)
        }
        const pat = () => f.call('ActivityGrowUpTouchHeadReq', { activity_id: 60002 })
        const packets = pat()
        const single = read(packets)
        assert.deepEqual(
            single.activitys.map((r) => r.id),
            [60002],
        )
        assert.deepEqual(single.confs, [])
        assert.deepEqual(single.del_activitys, [])
        assert.equal(single.activitys[0].data.grow_up.is_touch_head, 1)
        assert.deepEqual([...new Set(evaluated)], [60002])
        assert(!packets.some((p) => [10422, 10429, 10434, 10772].includes(p.id)))
        const trained = f.call('ActivityGrowUpTrainReq', { activity_id: 60002, train_option_id: 1 })
        const result = read(trained)
        assert.deepEqual(
            result.activitys.map((r) => r.id),
            [60002],
        )
        assert.equal(result.activitys[0].rewards.find((r) => r.id === 600020101).val, 1)
        assert(trained.some((p) => p.id === 10429))
        assert(!trained.some((p) => p.id === 10772))
        f.game.clock = () => 1800000000 + 86400
        const next = pat()
        const full = read(next)
        assert(full.activitys.some((r) => r.id === 60001))
        assert(full.confs.some((r) => r.activity_id === 60002))
        assert(next.some((p) => p.id === 10772))
    } finally {
        f.store.close()
    }
})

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
