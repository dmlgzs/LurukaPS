import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { queryDraft, readDraftField } from '../src/query-draft.js'
import { journeyModel, notifyJourney } from '../src/journey.js'

test('stable local observer borrows journey rows and same-transaction source changes still notify', () => {
    const f = achievementFixture('journey-local-read')
    try {
        const base = f.state(),
            target = journeyModel(f.tables).targets.find((row) => row.supported && row.tokens[0] === 12045)
        assert(target)
        const [, task, node] = target.tokens
        base.tasks = [{ task_id: task, finish_nodes: [] }]
        notifyJourney(
            { tables: f.tables, state: base, now: 1800000000, pushBefore: () => {} },
            'CSProtoTaskClientAfter',
        )
        const before = structuredClone(base.journey),
            { state, borrowed } = queryDraft(base, true, true),
            packets = [],
            c = { tables: f.tables, state, now: 1800000000, pushBefore: (name, value) => packets.push({ name, value }) }
        notifyJourney(c, 'CSProtoTryDeleteWorldObj')
        assert(borrowed('journey'), 'stable observation must not copy journey targets')
        assert.equal(packets.length, 0)
        state.tasks = [{ task_id: task, finish_nodes: [node] }]
        notifyJourney(c, 'CSProtoTaskClientAfter')
        assert.equal(packets.length, 1)
        assert.equal(packets[0].value.journey_target.find((r) => r.target_id === target.id).target_reward_status, 1)
        assert.notEqual(readDraftField(state, 'journey'), base.journey)
        assert.deepEqual(base.journey, before)
        notifyJourney(c, 'CSProtoTryDeleteWorldObj')
        assert.equal(packets.length, 1)
    } finally {
        f.store.close()
    }
})
