import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { journeyModel, journeySnapshot, notifyJourney } from '../src/journey.js'

test('11880 limits login targets to open cards, sends isolated progress and retains chapter transitions', () => {
    const f = achievementFixture('journey-target-wire')
    try {
        const model = journeyModel(f.tables),
            sync = f.entryPackets.find((p) => p.id === 11880)
        const entry = f.protocol.decode('SCJourneySync', sync.payload)
        const visible = entry.journey_task
            .filter((t) => t.task_is_unlock)
            .flatMap((t) => model.byTask.get(t.task_id).ids)
        assert.deepEqual(entry.journey_target.map((t) => t.target_id).sort(), visible.sort())
        assert.equal(entry.journey_task.length, model.tasks.length)
        assert(!visible.includes(1120007))
        assert(visible.includes(1010001))
        const state = structuredClone(f.state()),
            frames = []
        const c = {
            tables: f.tables,
            state,
            now: f.game.clock(),
            pushBefore(name, data) {
                assert.equal(name, 'SCProtoJourneySync')
                frames.push(data)
            },
        }
        const full = journeySnapshot(f.tables, state, c.now)
        assert.equal(full.journey_target.length, model.owner.size)
        const size = (data) => f.protocol.encode('SCJourneySync', data).length
        assert(sync.payload.length < size(full))
        state.simpleProduced = { '3:1000001': 1 }
        notifyJourney(c, 'CSProtoSimpleProductStart')
        assert.equal(frames.length, 1)
        const delta = frames.pop()
        assert.equal(delta.journey_task, undefined)
        assert.deepEqual(delta.journey_target, [
            {
                target_id: 1010001,
                target_progress: [{ condition_id: 12067, condition_val: 1 }],
                target_reward_status: 0,
            },
        ])
        assert.equal(state.journey.targets[1010001].value, 1)
        notifyJourney(c, 'CSProtoSimpleProductStart')
        assert.equal(frames.length, 0)
        state.simpleProduced['3:1000001'] = 5
        notifyJourney(c, 'CSProtoSimpleProductStart')
        assert.equal(frames.length, 1)
        const completed = frames.pop()
        assert(completed.journey_task.some((t) => t.task_id === 20000))
        assert.equal(completed.journey_target.find((t) => t.target_id === 1010001).target_reward_status, 1)
        console.log('11880 bytes', { full: size(full), entry: sync.payload.length, progress: size(delta) })
    } finally {
        f.store.close()
    }
})
