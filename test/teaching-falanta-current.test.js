import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1110011,
    train: 313,
    hero: 111001,
    scenes: [6275, 6276],
    source: 'ba3d19d3ef1764dbf52a526ed3230a345aae9b65b5d177409ca53a1260696d7a',
}

test('current Falanta teaching keeps its exact skill steps pending across client self-retries and completes both actual scenes', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.deepEqual(
        rule.ops.filter((op) => op.kind === 'skill').map((op) => [op.id, op.index, op.count]),
        [
            [11100105, 0, 1],
            [11100105, 2, 1],
            [11100105, 5, 1],
        ],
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
        f.dispatch(f.skillFrame(11100105, 0))
        f.advance(999)
        reject()
        f.advance(1)
        const second = f.skillFrame(11100105, 2)
        f.dispatch(second)
        assert.equal(f.proof().source, profile.source)
        const pending = structuredClone(f.proof())
        f.advance(2499)
        reject()
        f.advance(12001)
        assert.deepEqual(
            f.proof(),
            pending,
            'unobserved client timeouts do not manufacture a success or reset earlier facts',
        )
        reject()
        f.dispatch(second)
        assert.deepEqual(
            f.proof(),
            pending,
            'an old exact report remains a retry after the client restarts its listener',
        )
        const last = f.skillFrame(11100105, 5)
        f.dispatch(last)
        const accepted = structuredClone(f.proof())
        f.dispatch(last)
        assert.deepEqual(f.proof(), accepted)
        f.advance(999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().storyCampaign.status, 2)
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(6276)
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
