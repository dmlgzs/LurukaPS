import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { ErrorCode } from '../src/error-codes.js'
import { activityTeachingComplete } from '../src/activity-teaching.js'
import { committedPlayer } from './helpers/committed-player.js'

test('current Chiyo trial326 counts authored event branches, then six fresh marks and the exact cast before normal second-scene victory', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === 1040011)
    assert.equal(rule.sourceSha256, '706cd08435638ede81d4df87193a3a07f30ef4f3aa68e2354121c8465ea06704')
    assert.deepEqual(
        rule.ops.map((op) => op.kind),
        ['branch-sum', 'wait', 'element', 'skill', 'wait'],
    )
    assert.deepEqual(
        rule.ops[0].children.map((op) => [op.id, op.increment]),
        [
            [104001580, 3],
            [104001582, 3],
            [104001583, 4],
            [104001593, 2],
            [104001594, 2],
            [104001599, 3],
            [104001629, 3],
        ],
    )
    const broken = structuredClone(rule)
    delete broken.ops[0].children[6].elementContract
    assert.throws(
        () => currentTeachingReceipt(broken, '1', { kind: 'element' }),
        (error) => error.code === ErrorCode.GameConfig,
        'every branch needs a producer, including unused alternatives',
    )
    const f = teachingProfileFixture({
        fsm: 1040011,
        train: 326,
        hero: 104001,
        scenes: [62001, 62002],
        activity: 110002,
    })
    const kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) })
    const reject = () => {
        const before = structuredClone(f.state())
        assert.throws(kill)
        assert.deepEqual(f.state(), before)
    }
    const total = () => f.proof().child_counts.reduce((n, count, i) => n + count * rule.ops[0].children[i].increment, 0)
    try {
        assert.equal(f.state().storyCampaign.teaching_activity, 110002)
        const claim = () => f.call('ActivityReward', { activity_id: 110002, reward_id_list: [1100021] })
        assert.throws(claim, /conditions not complete/)
        assert.equal(
            activityTeachingComplete(f.tables, { ...f.state(), teachingRecords: [326] }, 110002, 326, 110002),
            false,
            'ordinary course completion alone does not invent activity progress',
        )
        reject()
        const earlyMark = f.elementFrame({ id: 310010053 }),
            earlyCast = f.skillFrame(10400105)
        f.dispatch(earlyMark)
        f.dispatch(earlyCast)
        assert.equal(total(), 0, 'later-stage events cannot satisfy the accumulator')
        f.dispatch(f.elementFrame({ id: 104001593, executor: 'enemy' }))
        f.dispatch(f.elementFrame({ id: 104001593, operation: 7, uid: 991001 }))
        f.dispatch(f.elementFrame({ id: 104001593, operation: 1, uid: 991001 }))
        assert.equal(total(), 0, 'wrong executor and incoming updates are not fresh layer-control injections')
        const two = f.elementFrame({ id: 104001593 })
        f.dispatch(two)
        assert.equal(total(), 2)
        f.dispatch(two)
        assert.equal(total(), 2, 'a replay cannot add the branch again')
        const retainedCounts = f.proof().child_counts
        f.dispatch(f.elementFrame({ id: 104001580 }))
        assert.equal(total(), 5)
        assert.equal(
            retainedCounts.reduce((n, count) => n + count, 0),
            1,
            'updates do not mutate a borrowed proof array',
        )
        reject()
        f.reconnect()
        assert.equal(total(), 5, 'reconnect preserves observed branch progress')
        f.advance(1)
        f.dispatch(f.elementFrame({ id: 104001583 }))
        assert.equal(f.proof().op, 2, '2+3+4 reaches the threshold through the authored overflow clamp')
        assert.equal(f.proof().count, 0)
        assert.equal(f.proof().child_counts, undefined)
        const beforeWait = f.elementFrame({ id: 310010053 })
        f.dispatch(beforeWait)
        f.advance(1999)
        reject()
        f.advance(1)
        f.dispatch(beforeWait)
        f.dispatch(earlyMark)
        assert.equal(f.proof().count, 0, 'premature marks remain consumed after the wait opens')
        f.dispatch(f.elementFrame({ id: 310010053, executor: 'enemy' }))
        const mark = f.elementFrame({ id: 310010053 })
        f.dispatch(mark)
        f.dispatch(mark)
        assert.equal(f.proof().count, 1)
        for (let i = 0; i < 4; i++) f.dispatch(f.elementFrame({ id: 310010053, operation: 7 }))
        assert.equal(f.proof().count, 5)
        reject()
        f.dispatch(f.elementFrame({ id: 310010053, operation: 7 }))
        assert.equal(f.proof().op, 3)
        f.dispatch(earlyCast)
        assert.equal(f.proof().op, 3, 'the earlier cast cannot satisfy the newly active stage')
        f.dispatch(f.skillFrame(10400105, 1))
        assert.equal(f.proof().op, 3)
        f.advance(1)
        f.dispatch(f.skillFrame(10400105))
        assert.equal(f.proof().op, rule.ops.length)
        f.advance(1999)
        reject()
        f.advance(1)
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        const response = f.protocol.byName.get('CSProtoObjBattleInfoSync').rsp
        f.protocol.encode = function (name, data) {
            if (name === response) throw Error('chiyo-kill-codec')
            return encode.call(this, name, data)
        }
        try {
            assert.throws(kill, /chiyo-kill-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before, 'encoding failure rolls back kills, proof and completion')
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(326))
        f.nextScene(62002)
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        const beforeCompletion = structuredClone(f.state()),
            originalEncode = f.protocol.encode
        const activityProtocol = f.protocol.byName.get('CSProtoActivitySync')
        f.protocol.encode = function (name, data) {
            if (name === activityProtocol.rsp) throw Error('chiyo-activity-codec')
            return originalEncode.call(this, name, data)
        }
        try {
            assert.throws(() => f.call('EndDungeonScene', { result: 3 }), /chiyo-activity-codec/)
        } finally {
            f.protocol.encode = originalEncode
        }
        assert.deepEqual(f.state(), beforeCompletion, 'activity completion and teaching records roll back together')
        const completedPackets = f.call('EndDungeonScene', { result: 3 })
        const activityPacket = completedPackets.find((packet) => packet.id === activityProtocol.id)
        assert(activityPacket, 'full victory immediately publishes updated activity reward state')
        const activity = f.protocol
            .decode(activityProtocol.rsp, activityPacket.payload)
            .activitys.find((row) => row.id === 110002)
        assert.equal(activity.rewards.find((row) => row.id === 1100021).state, 1)
        assert.equal(activity.rewards.find((row) => row.id === 1100021).flag, 0)
        assert.equal(f.protocol.decode(activityProtocol.rsp, activityPacket.payload).activitys.length, 1)
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === 326).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === 326).passReward, '')
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
        claim()
        const claimedAssets = teachingProfileAssets(f.state())
        assert.notDeepEqual(
            claimedAssets,
            f.initialAssets,
            'the configured activity drop is granted after full victory',
        )
        assert(f.state().activities[110002].claims.includes(1100021))
        assert.equal(
            activityTeachingComplete(f.tables, f.state(), 110002, 326, 110001),
            false,
            'a different activity cannot borrow this completion',
        )
        claim()
        assert.deepEqual(
            teachingProfileAssets(f.state()),
            claimedAssets,
            'repeat claims do not duplicate the activity drop',
        )
        f.reconnect()
        assert(f.state().activities[110002].claims.includes(1100021))
        const persisted = committedPlayer(f.store, f.state().player.basic_info.id).persisted
        assert.deepEqual(persisted.activityTeachingRecords[110002], [326])
        assert(persisted.activities[110002].claims.includes(1100021))
        f.advance(1)
        f.call('TeachStart', { id: 326, activity_id: 110002 })
        f.call('TrialGroupChange', { open: true, trial_id: f.tables.find('dungeon_scene', 62001).trialsId })
        f.call('StartDungeonClientOk')
        f.dispatch(two)
        assert.equal(f.proof(), undefined, 'a new instance cannot inherit an old injection or its branch count')
        reject()
    } finally {
        f.store.close()
    }
})
