import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { notifyAchievements, notifyConditionAchievements } from '../src/achievements.js'

const notices = (f, packets) =>
    packets
        .filter((packet) => packet.id === f.protocol.byName.get('CSProtoAchievementFinishNotice').id)
        .map((packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload).id)

test('9901 follows completed9900 before the action ACK, rolls back with its action and does not repeat on progress, claim or login', () => {
    const f = petModelFixture('achievement-finish-notice-current'),
        row = f.tables.get('achievement').find((row) => row.finishCondition === '15080#10'),
        report = (value) => f.call('ClientBehaviourRecord', { key: 15080, args: [value] })
    try {
        assert(row)
        assert.deepEqual(notices(f, f.entryPackets), [])
        assert.deepEqual(notices(f, report(9)), [])
        assert.equal(f.state().achievements.entries[row.id].finishTime, 0)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.store.flushPending()
        const disk = committedPlayer(f.store, f.session.id)
        f.protocol.encode = function (schema, value, ...args) {
            if (schema === f.protocol.byName.get('CSProtoAchievementFinishNotice').rsp)
                throw Error('achievement-notice-codec')
            return encode.call(this, schema, value, ...args)
        }
        try {
            assert.throws(() => report(10), /achievement-notice-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        const packets = report(10),
            syncIndex = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id),
            noticeIndex = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementFinishNotice').id),
            ackIndex = packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoClientBehaviourRecord').id)
        assert.deepEqual(notices(f, packets), [row.id])
        assert(syncIndex >= 0 && syncIndex < noticeIndex && noticeIndex < ackIndex)
        const sync = f.protocol.decode(f.protocol.byId.get(packets[syncIndex].id).rsp, packets[syncIndex].payload)
        assert.equal(sync.achievements.find((a) => a.id === row.id).finish_time, '1800000000')
        assert.deepEqual(notices(f, report(10)), [])
        assert.deepEqual(notices(f, f.call('AchievementReward', { u32: row.id })), [])
        assert.deepEqual(notices(f, f.call('AchievementReward', { u32: row.id })), [])
        f.store.flushPending()
        assert(committedPlayer(f.store, f.session.id).persisted.achievements.entries[row.id].claimed)
        assert.deepEqual(notices(f, f.call('EnterGame', { open_id: f.name }, {})), [])
    } finally {
        f.store.close()
    }
})

test('source-scoped achievement completion emits one notice even when the ordinary observer runs again in the same transaction', () => {
    const f = petModelFixture('achievement-source-finish-notice'),
        row = f.tables.get('achievement').find((row) => row.finishCondition === '13086#0#50'),
        packets = []
    try {
        f.store.transact(f.session.id, 1800000000, (state) => {
            // A trusted completed break counter; not a full combat replay.
            state.enemyBreakProgress = { version: 1, revision: 1, count: '50' }
            const c = {
                tables: f.tables,
                state,
                now: 1800000000,
                pushBefore: (name, value) => packets.push(f.game.packet(name, value)),
            }
            notifyConditionAchievements(c, 'enemy-break')
            notifyConditionAchievements(c, 'enemy-break')
            notifyAchievements(c)
        })
        assert.deepEqual(notices(f, packets), [row.id])
        assert(f.state().achievements.entries[row.id].finishTime > 0)
        const first = packets.find((p) => p.id === f.protocol.byName.get('CSProtoAchievementSync').id)
        assert(
            first &&
                packets.indexOf(first) <
                    packets.findIndex((p) => p.id === f.protocol.byName.get('CSProtoAchievementFinishNotice').id),
        )
    } finally {
        f.store.close()
    }
})

test('claim-time observation preserves the first completion notice and syncing an already completed receipt never fabricates another', () => {
    const f = petModelFixture('achievement-claim-finish-notice'),
        row = f.tables.get('achievement').find((row) => row.finishCondition.startsWith('2007#')),
        taskId = Number(row.finishCondition.split('#')[1])
    try {
        f.store.transact(f.session.id, 1800000000, (state) => {
            state.taskRecords = [...(state.taskRecords ?? []), { task_id: taskId, count: 1, time: 1800000000 }]
        })
        const packets = f.call('AchievementReward', { u32: row.id })
        assert.equal(notices(f, packets).filter((id) => id === row.id).length, 1)
        const count = notices(f, packets)
        assert.equal(new Set(count).size, count.length)
        assert(f.state().achievements.entries[row.id].claimed)
        assert.deepEqual(notices(f, f.call('AchievementReward', { u32: row.id })), [])
        const award = f.tables.get('achievement_award').toSorted((a, b) => a.achiPoint - b.achiPoint)[0],
            levelGoal = f.tables.get('achievement').find((row) => row.finishCondition === '2004#20'),
            historical = new Set()
        f.store.transact(f.session.id, 1800000000, (state) => {
            // Trusted historical receipts qualify one point-award tier. Keep
            // level goals unobserved so9905 must carry their new finish notice.
            let points = Object.entries(state.achievements.entries).reduce(
                (sum, [id, saved]) => sum + (saved.finishTime ? f.tables.find('achievement', Number(id)).achPoint : 0),
                0,
            )
            for (const goal of f.tables.get('achievement')) {
                if (points >= award.achiPoint) break
                if (goal.finishCondition.startsWith('2004#') || state.achievements.entries[goal.id]?.finishTime)
                    continue
                state.achievements.entries[goal.id] = { value: goal.param, finishTime: 1799999900, claimed: false }
                historical.add(goal.id)
                points += goal.achPoint
            }
            state.player.basic_info.lv = 20
        })
        const pointPackets = f.call('GetAchievementPointReward', { u32: award.id }),
            finished = notices(f, pointPackets)
        assert(finished.includes(levelGoal.id))
        assert.equal(finished.length, new Set(finished).size)
        assert(finished.every((id) => !historical.has(id)))
        assert.equal(f.state().achievements.lastAwardPoint, award.achiPoint)
        assert.deepEqual(notices(f, f.call('GetAchievementPointReward', { u32: award.id })), [])
    } finally {
        f.store.close()
    }
})
