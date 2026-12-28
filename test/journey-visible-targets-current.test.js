import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import {
    journeyModel,
    journeySnapshot,
    notifyJourney,
    publishJourney,
    insertJourneyUnlock,
    claimJourney,
} from '../src/journey.js'
import { ErrorCode } from '../src/error-codes.js'

test('9869 shares unlock checks for a panel but observes the new receipts after the grant', () => {
    const f = achievementFixture('journey-batch-current', ':memory:', { storeOptions: { layoutVersion: 5 } })
    try {
        const model = journeyModel(f.tables)
        // Two chains off 30009. Only the earned target facts are supplied.
        const ids = [30009, 30010, 30011, 30012, 30017, 30018, 30019]
        const qualify = (state) => {
            state.player.basic_info.lv = 30
            state.journey.tasks[20000] = { claimed: true, complete: true }
            state.journey.claimRevision++
            for (const id of ids)
                for (const target of model.byTask.get(id).ids) {
                    state.journey.targets[target] = {
                        value: model.byTarget.get(target).targetParam,
                        complete: true,
                        claimed: false,
                    }
                }
            journeySnapshot(f.tables, state, f.game.clock())
        }
        f.store.transact(f.session.id, 0, qualify)
        const state = structuredClone(f.state())
        const read = model.systemFacts
        let calls = 0
        const frames = []
        model.systemFacts = (...args) => {
            calls++
            return read(...args)
        }
        try {
            claimJourney(
                { tables: f.tables, state, now: f.game.clock(), pushBefore: (name, row) => frames.push(row) },
                { u32s: ids },
            )
        } finally {
            model.systemFacts = read
        }
        assert.equal(calls, 3, 'one initial observation, one admission and one post-grant view')
        assert.equal(frames.length, 1)
        assert.equal(frames[0].point_val, 7)
        const claim = (u32s) => f.call('JourneyTaskFinish', { u32s })
        const before = f.state().player.basic_info.gold
        assert.throws(() => claim([...ids, 30020]), { code: ErrorCode.JourneyTypeLock })
        assert.equal(f.state().player.basic_info.gold, before)
        const granted = claim(ids)
        assert.equal(f.state().player.basic_info.gold - before, 7000)
        assert.equal(f.reply(granted, 9869).rewards.length, 14)
        assert.deepEqual(f.reply(claim(ids), 9869).rewards, [])
        assert.equal(f.state().player.basic_info.gold - before, 7000)
    } finally {
        f.store.close()
    }
})

test('11880 hatch completion unlocks its successor with retained progress and the same state as a fresh snapshot', () => {
    const f = achievementFixture('journey-hatch-successor')
    try {
        const state = structuredClone(f.state()),
            model = journeyModel(f.tables),
            now = f.game.clock()
        const ledger = state.journey
        // Completed prerequisite chapters and an already observed count on
        // the locked successor. No replay of the story or reward grants.
        ledger.tasks[20000] = { claimed: true }
        for (const task of [20000, 20001, 20101, 20201, 20301])
            for (const id of model.byTask.get(task).ids)
                ledger.targets[id] = { value: model.byTarget.get(id).targetParam, complete: true, claimed: false }
        ledger.targets[2030029] = { value: 1, complete: false, claimed: false }
        const calendar = journeySnapshot(f.tables, state, now, undefined, { entry: true })
        const previous = ledger.visibleTaskIds
        assert(calendar.journey_task.find((r) => r.task_id === 30028).task_is_unlock)
        assert(!calendar.journey_task.find((r) => r.task_id === 30029).task_is_unlock)
        assert(!calendar.journey_target.some((r) => r.target_id === 2030029))
        ledger.targets[2030028] = { value: 1, complete: true, claimed: false }
        ledger.targetRevision++
        const reference = structuredClone(state)
        const full = journeySnapshot(f.tables, reference, now)
        const packets = []
        const c = { state, now, tables: f.tables, pushBefore: (name, data) => packets.push(f.game.packet(name, data)) }
        publishJourney(c, undefined, [2030028])
        insertJourneyUnlock(f.game, packets, previous, state)
        assert.deepEqual(
            packets.map((p) => p.id),
            [9866, 11880],
        )
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        assert.deepEqual(decode(packets[0]).sub_type, [30029])
        const delta = decode(packets[1])
        assert.deepEqual(
            delta.journey_target.map((r) => r.target_id),
            [2030028, 2030029],
        )
        assert.equal(delta.journey_target[1].target_progress[0].condition_val, 1)
        assert.deepEqual(
            delta.journey_task.map((r) => r.task_id),
            [30028, 30029],
        )
        assert.equal(delta.journey_task[1].task_is_unlock, true)
        const patch = new Map(delta.journey_task.map((r) => [r.task_id, r]))
        assert.deepEqual(
            calendar.journey_task.map((row) => patch.get(row.task_id) ?? row),
            full.journey_task,
        )
        assert.equal(ledger.visibleTaskIds, reference.journey.visibleTaskIds)
        assert.equal(ledger.sourceSignature, reference.journey.sourceSignature)
        publishJourney(c, undefined, [2030028])
        assert.equal(packets.length, 2)
    } finally {
        f.store.close()
    }
})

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
