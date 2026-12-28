import test from 'node:test'
import assert from 'node:assert/strict'
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1120011,
    train: 305,
    hero: 112001,
    scenes: [6259, 6260],
    source: 'b72ce103de75378c6dd2a6440263a87ad4a6fcb1b71f54e73b96cb0a02236420',
}

test('current Jisebel teaching follows the actual skill alternatives and waits, then completes both scenes without permanent grants', () => {
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(11200105))
        const first = structuredClone(f.proof())
        assert(first, 'current skill packet must establish a proof for this teaching')
        assert.equal(first.source, profile.source)
        // Source node3 exits when either index1 or2 sets the shared flag.
        f.dispatch(f.skillFrame(11200110, 1))
        assert.notEqual(f.proof().op, first.op)
        reject()
        f.advance(4999)
        reject()
        f.advance(1)
        reject() // elapsed time alone cannot replace node5's later skill.
        const next = f.skillFrame(11200110, 4)
        f.dispatch(next)
        const accepted = structuredClone(f.proof())
        f.dispatch(next)
        assert.deepEqual(f.proof(), accepted, 'same skill observation cannot count twice')
        f.advance(2999)
        reject()
        f.advance(1)
        const targets = f.targets().map((row) => row.uid)
        kill()
        for (const id of targets) {
            assert.equal(f.state().combat.entities[id].hp, 0)
            assert.equal(f.state().storyKillReceipts['6259:' + id].source, profile.source)
        }
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().storyCampaign.status, 2)
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(6260)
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
        assert.equal(f.state().trialGroup, undefined)
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
        const unsupported = f.tables.get('train_task').find((row) => row.heroId === 103002),
            exited = structuredClone(f.state())
        assert(unsupported)
        assert.throws(
            () => f.call('TeachStart', { id: unsupported.taskid }),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(
            f.state(),
            exited,
            'an unimplemented authored condition fails before another room or trial roster is installed',
        )
    } finally {
        f.store.close()
    }
})
