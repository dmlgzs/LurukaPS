import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { journeyModel, journeySnapshot } from '../src/journey.js'

test('11881 sends trace alone on stable facts, explicit zero on cancel and full 11880 on new eligibility', () => {
    const f = achievementFixture('journey-trace-delta')
    const model = journeyModel(f.tables)
    const map = model.tasks.map
    try {
        // Official 20261215214826 rows320/332/333, chapter 20000 already claimed.
        f.store.transact(f.session.id, 0, (s) => {
            s.journey.tasks[20000] = { claimed: true, complete: true }
            s.journey.claimRevision++
            journeySnapshot(f.tables, s, f.game.clock())
        })
        const sync = (request) => {
            const packets = f.call('JourneyClientTrace', request)
            const updates = packets.filter((p) => p.id === 11880)
            assert.equal(updates.length, 1)
            assert(packets.indexOf(updates[0]) < packets.findIndex((p) => p.id === 11881))
            return updates[0].payload
        }
        let builds = 0
        model.tasks.map = function (...args) {
            builds++
            return map.apply(this, args)
        }
        const trace = { journey_id: 1120007, is_trace: true }
        const selected = sync(trace)
        assert.deepEqual(selected, f.protocol.encode('SCJourneySync', { trace_id: 1120007 }))
        assert.deepEqual(sync({ journey_id: 1120007 }), f.protocol.encode('SCJourneySync', { trace_id: 0 }))
        assert.equal(builds, 0)
        f.completedTask(108016)
        const full = sync(trace)
        const data = f.protocol.decode('SCJourneySync', full)
        assert.equal(data.trace_id, 1120007)
        assert(data.journey_task.find((row) => row.task_id === 70016)?.task_is_unlock)
        assert.equal(builds, 1)
        assert(data.journey_target.length > 0)
        console.log('11880 bytes', { selected: selected.length, full: full.length })
    } finally {
        model.tasks.map = map
        f.store.close()
    }
})
