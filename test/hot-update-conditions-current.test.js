import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { configTime } from '../src/time-definitions.js'
import { conditionTimeValue } from '../src/condition-time.js'
import { battlePassTaskModel, battlePassTaskSnapshot, recordBattlePassRepeatClear } from '../src/battle-pass-tasks.js'
import { prepareBattlePass } from '../src/battle-pass.js'
import { journeyModel, journeySnapshot, journeyUnlocked } from '../src/journey.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'

const now = configTime('20261219-120000')

test('current new battle-pass tasks share the published time windows and claim their cultivation/repeat clear progress once', () => {
    const f = achievementFixture('hot-current-pass-time', ':memory:', { now })
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    const get = (id) => battlePassTaskSnapshot(f.tables, f.state(), now).forever_task.find((r) => r.task_id === id)
    const claim = (id) => f.call('BattlePassGetTaskReward', { task_id: id })
    try {
        for (const id of [1001308, 1001309]) {
            assert(battlePassTaskModel(f.tables).rows.find((r) => r.id === id).supported)
            assert.equal(get(id).curr_count, 0)
            assert.throws(() => claim(id))
        }
        const packet = f.entryPackets.find((p) => p.id === f.protocol.byName.get('CSProtoSyncCommonTimeConf').id)
        const time = f.protocol
            .decode(f.protocol.byName.get('CSProtoSyncCommonTimeConf').rsp, packet.payload)
            .data_list.find((r) => r.time_id === 100013)
        assert.equal(time.start_time, '0')
        assert(conditionTimeValue(f.tables, 100013, Number(time.end_time)))
        assert(
            conditionTimeValue(f.tables, 100013, Number(time.end_time) + 0.5),
            'fractional arena seconds use the containing epoch second',
        )
        assert.equal(conditionTimeValue(f.tables, 100013, Number(time.end_time) + 1), false)
        assert.equal(conditionTimeValue(f.tables, 999999, now), false, 'unknown unapproved time IDs are closed')
        // Explicit final checkpoints; no cultivation run or chapter is replayed.
        edit((s) => {
            s.activities[60002] ??= { claims: [] }
            s.activities[60002].growup ??= {}
            s.activities[60002].growup.end_data = {
                complete_end: f.tables
                    .get('game_events_cul_end')
                    .filter((r) => r.systemId === 60002)
                    .map((r) => ({ id: r.endingId })),
            }
            assert(recordBattlePassRepeatClear(f.tables, s, { event: 10001, level: 10110, mode: 1 }, now))
        })
        assert.equal(get(1001308).curr_count, 5)
        assert.equal(get(1001309).curr_count, 1)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        const response = f.protocol.byName.get('CSProtoBattlePassGetTaskReward').rsp
        f.protocol.encode = function (name, value) {
            if (name === response && value.rewards?.length) throw Error('time-pass-codec')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(() => claim(1001308), /time-pass-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        for (const id of [1001308, 1001309]) {
            const packets = claim(id),
                result = f.reply(packets, 18002)
            assert.equal(result.rewards[0].itemnum, id === 1001308 ? 2500 : 2000)
            assert.deepEqual(f.reply(claim(id), 18002).rewards, [])
        }
        const saved = committedPlayer(f.store, f.session.id).persisted
        const prepared = prepareBattlePass(f.tables, saved, now)
        assert(prepared.ledger.tasks.forever.claimed.includes(1001308))
        assert(prepared.ledger.tasks.forever.claimed.includes(1001309))
    } finally {
        f.store.close()
    }
})

test('current Chiyo journey observes real task acceptance, retains its unlock for completion and rolls back reward encoding failures', () => {
    const f = achievementFixture('hot-current-journey-time', ':memory:', { now })
    const edit = (fn) => f.store.transact(f.session.id, 0, fn)
    const model = journeyModel(f.tables),
        row = model.byTask.get(40008)
    const isUnlocked = () => journeyUnlocked(model, f.state(), row, now)
    try {
        edit((s) => {
            s.tasks = []
            s.taskRecords = f.tables
                .get('task')
                .filter((r) => r.type === 1)
                .map((r) => ({ task_id: r.id, count: 1 }))
            s.player.basic_info.lv = 60
            s.journey.tasks[20000] = { complete: true, claimed: true }
            s.journey.claimRevision++
            f.game.systemUnlocks.prepare(s)
        })
        assert.equal(isUnlocked(), false)
        const accepted = f.call('TaskAccept', { u32: 600001 })
        assert(isUnlocked())
        assert(
            accepted.some((p) => p.id === 11880),
            'acceptance immediately republishes the journey card',
        )
        const graph = new TaskGraphs(f.tables).get(600001)
        // Trusted final-node checkpoint; the actual TaskFinish producer writes history.
        edit((s) => {
            s.tasks.find((r) => r.task_id === 600001).nodes = [makeNode(graph, graph.end, s)]
        })
        f.call('TaskFinish', { u32: 600001 })
        assert(!f.state().tasks.some((r) => r.task_id === 600001))
        assert(isUnlocked(), 'an observed unlock is not revoked when the active task completes')
        const snapshot = journeySnapshot(f.tables, f.state(), now)
        assert.equal(snapshot.journey_target.find((r) => r.target_id === 5040008).target_reward_status, 1)
        const claim = () => f.call('JourneyTaskFinish', { u32s: [40008] })
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        const response = f.protocol.byName.get('CSProtoJourneyTaskFinish').rsp
        f.protocol.encode = function (name, value) {
            if (name === response && value.rewards?.length) throw Error('time-journey-codec')
            return encode.call(this, name, value)
        }
        try {
            assert.throws(claim, /time-journey-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        claim()
        assert(f.state().journey.targets[5040008].claimed)
        assert.deepEqual(f.protocol.decode(response, claim().find((p) => p.id === 9869).payload).rewards, [])
        const saved = committedPlayer(f.store, f.session.id).persisted
        assert(saved.journey.tasks[40008].unlock_receipt)
        assert(saved.journey.targets[5040008].claimed)
        const old = { ...saved, journey: { ...saved.journey, tasks: { ...saved.journey.tasks, 40008: undefined } } }
        assert.equal(
            journeyUnlocked(model, old, row, now),
            false,
            'old completion history cannot fabricate a first unlock',
        )
    } finally {
        f.store.close()
    }
})
