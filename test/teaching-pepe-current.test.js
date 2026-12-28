import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1010081,
    train: 325,
    hero: 101008,
    scenes: [6299, 62000],
    source: '6320b0a6fd037addc44153dc7cfd2286de8b4cee79391be64fdc197331a93d88',
}

test('current Pepe teaching accepts either authored skill, keeps later exact-index waits and reaches its actual next scene', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.deepEqual(
        rule.ops[0].children.map((child) => [child.id, child.index]),
        [
            [10100812, 0],
            [10100813, 0],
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
        f.dispatch(f.skillFrame(10100810))
        assert.equal(f.proof(), undefined, 'an unrelated published skill is not one of the two authored alternatives')
        const choice = f.skillFrame(10100813)
        f.dispatch(choice)
        assert.equal(f.proof().source, profile.source)
        assert.equal(f.proof().op, 2)
        const accepted = structuredClone(f.proof())
        f.dispatch(choice)
        assert.deepEqual(f.proof(), accepted, 'first-success does not allow the same event to count again')
        f.advance(999)
        reject()
        f.advance(1)
        f.dispatch(f.skillFrame(10100843, 1))
        f.advance(999)
        reject()
        f.advance(1)
        f.dispatch(f.skillFrame(10100843, 0))
        assert.equal(f.proof().op, 4, 'the later stage requires index3, independently of the earlier any-of')
        f.advance(1)
        f.dispatch(f.skillFrame(10100843, 3))
        f.advance(1999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().storyCampaign.status, 2)
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(62000)
        assert.equal(f.state().world.map_id, 62000, 'the second authored room is62000, not the adjacent map6300')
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
