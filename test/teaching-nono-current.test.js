import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1990031,
    train: 318,
    hero: 199003,
    scenes: [6285, 6286],
    source: '172568c9a51e84149fa485ee0d709eaa8e0b9e0909d1e44c40082dc936eeb6a1',
}

test('current Nono teaching observes ordered owner buffs from both charged attack tracks and keeps its parallel terminal immediate', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.producerContractsRequired, true)
    assert.deepEqual(
        rule.ops.map((op) => [op.kind, op.id, op.executorTypes, op.networkOperations]),
        [
            ['element', 199003236, [1], [1, 7]],
            ['element', 199003235, [1], [1, 7]],
        ],
    )
    const broken = structuredClone(rule)
    delete broken.ops[0].elementContract
    assert.throws(
        () => currentTeachingReceipt(broken, '1', { kind: 'element', element: { uniqueId: '1' } }),
        (error) => error.code === ErrorCode.GameConfig,
    )
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(19900343))
        assert.equal(f.proof(), undefined, 'a skill cast is not proof of either owner injection')
        f.dispatch(f.elementFrame({ id: 199003236, executor: 'enemy' }))
        assert.equal(f.proof(), undefined, 'the graph waits for a Hero executor')
        f.dispatch(f.elementFrame({ id: 199003236, operation: 10, uid: 977001 }))
        f.dispatch(f.elementFrame({ id: 199003236, uid: 977001 }))
        assert.equal(f.proof(), undefined, 'a remote snapshot cannot become a fresh local addition')
        const future = f.elementFrame({ id: 199003235 })
        f.dispatch(future)
        assert.equal(f.proof().op, 0, 'the second authored charge outcome cannot skip the first one')
        const first = f.elementFrame({ id: 199003236, operation: 7 })
        f.dispatch(first)
        assert.equal(f.proof().op, 1)
        const pending = structuredClone(f.proof())
        f.dispatch(first)
        f.dispatch(future)
        f.dispatch(f.elementFrame({ id: 199003235, operation: 3 }))
        assert.deepEqual(f.proof(), pending, 'replays and existing-instance updates do not supply a new trigger')
        reject()
        f.reconnect()
        assert.equal(f.proof().op, 1)
        f.dispatch(f.elementFrame({ id: 199003235 }))
        assert.equal(f.proof().op, 2)
        assert.equal(f.proof().source, profile.source)
        // Node4 starts Wait(3s) and StoryKillReq together. The 10799 caller
        // does not wait for the other parallel action to finish.
        kill()
        const firstScene = f.call('EndDungeonScene', { result: 3 })
        assert(!firstScene.some((p) => p.id === 10400))
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(profile.scenes[1])
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        const completed = f.call('EndDungeonScene', { result: 3 })
        const update = completed.find((p) => p.id === 10400)
        assert(update, 'normal course clear must refresh the matching trial without relogging')
        const data = f.protocol.decode(f.protocol.byId.get(10400).rsp, update.payload)
        assert.deepEqual(
            data.activitys.map((row) => row.id),
            [110002],
        )
        assert.deepEqual(
            data.activitys[0].rewards.find((r) => r.id === 1100022),
            { id: 1100022, state: 1, val: 1, flag: 1 },
        )
        assert(!f.state().activityTeachingRecords?.[110002]?.includes(profile.train))
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === profile.train).passReward, '')
        assert(!f.call('EndDungeonScene', { result: 3 }).some((p) => p.id === 10400))
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
