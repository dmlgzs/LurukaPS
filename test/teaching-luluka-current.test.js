import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1080021,
    train: 315,
    hero: 108002,
    scenes: [6279, 6280],
    source: '61027386e57550a986a8b8578337562444c019f8273830b6ae46ee89b31a8c06',
}

test('current Luluka teaching accepts instant target damage and fresh incoming buffs, then completes the actual two scenes', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.deepEqual(
        rule.ops.filter((op) => op.kind === 'element').map((op) => [op.id, op.executorTypes, op.networkOperations]),
        [
            [108002135, [14], [1]],
            [108002266, [1], [1, 7]],
            [108002269, [1], [1, 7]],
        ],
    )
    assert.equal(rule.ops[0].elementContract.runtimeIsLasting, false)
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(10800210))
        assert.equal(f.proof(), undefined, 'casting the producing skill does not substitute for its hit event')
        f.dispatch(f.elementFrame({ id: 108002135 }))
        assert.equal(f.proof(), undefined, 'the authored first executor is Monster, not Hero')
        const target = { id: 108002135, receiver: 'enemy', executor: 'enemy' }
        f.dispatch(f.elementFrame({ ...target, operation: 10, uid: 970001 }))
        f.dispatch(f.elementFrame({ ...target, uid: 970001 }))
        assert.equal(f.proof(), undefined, 'a remote snapshot cannot be relabelled as a new local injection')
        f.dispatch(f.elementFrame(target))
        assert.equal(f.proof().source, profile.source)
        assert.equal(f.proof().op, 1)
        reject()

        const incoming = f.elementFrame({ id: 108002266, operation: 7, uid: 970002 })
        f.dispatch(incoming)
        assert.equal(f.proof().op, 2)
        const accepted = structuredClone(f.proof())
        f.dispatch(incoming)
        f.dispatch(f.elementFrame({ id: 108002269, operation: 7, uid: 970002 }))
        f.dispatch(f.elementFrame({ id: 108002269, operation: 3 }))
        f.dispatch(f.elementFrame({ id: 108002269, operation: 10 }))
        assert.deepEqual(
            f.proof(),
            accepted,
            'duplicates, existing UID updates, layers and remote state add no trigger',
        )
        f.dispatch(f.elementFrame({ id: 108002269 }))
        reject()
        f.advance(1999)
        reject()
        f.advance(1)
        f.dispatch(f.skillFrame(10800213))
        f.dispatch(f.skillFrame(10800203))
        const once = structuredClone(f.proof()),
            last = f.skillFrame(10800203)
        f.dispatch(last)
        assert.deepEqual(f.proof(), once, 'same cast identity cannot supply both required releases')
        f.advance(1)
        f.dispatch(f.skillFrame(10800203))
        f.advance(1499)
        reject()
        f.advance(1)
        const targets = f.targets().map((row) => row.uid)
        kill()
        for (const id of targets) {
            assert.equal(f.state().combat.entities[id].hp, 0)
            assert.equal(f.state().storyKillReceipts['6279:' + id].source, profile.source)
        }
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(6280)
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === profile.train).passReward, '')
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.equal(f.state().storyCampaign, undefined)
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
