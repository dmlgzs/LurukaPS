import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1030021,
    train: 314,
    hero: 103002,
    scenes: [6277, 6278],
    source: '0b6670b20d2ffa89fd972dfbd57333caa4462525d11b2551cffc4143dd865ab7',
}

test('current Ruby teaching requires consumed-pack owner outcomes, exact charged indices and both authored waits before its two-scene completion', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.ops[1].children.length, 12)
    assert.deepEqual(
        rule.ops.filter((op) => op.kind === 'wait').map((op) => op.milliseconds),
        [1000, 2000],
    )
    assert.deepEqual(
        rule.ops.filter((op) => op.kind === 'element').map((op) => [op.id, op.executorTypes]),
        [
            [103002449, [1]],
            [103002450, [1]],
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
        const early = f.skillFrame(10300204, 2)
        f.dispatch(early)
        assert.equal(f.proof().op, 0)
        f.advance(1)
        f.dispatch(f.skillFrame(10300210))
        assert.equal(f.proof().op, 1)
        f.dispatch(early)
        assert.equal(f.proof().op, 1, 'a previously observed future cast cannot be re-used at the next stage')
        f.advance(1)
        f.dispatch(f.skillFrame(10300201, 1))
        assert.equal(f.proof().op, 2)
        f.dispatch(f.skillFrame(10300212))
        assert.equal(f.proof().op, 2, 'casting the producer skill does not prove its consumption result')
        f.dispatch(f.elementFrame({ id: 103002449, executor: 'enemy' }))
        f.dispatch(f.elementFrame({ id: 103002449, operation: 10, uid: 978001 }))
        f.dispatch(f.elementFrame({ id: 103002449, uid: 978001 }))
        assert.equal(f.proof().op, 2)
        const first = f.elementFrame({ id: 103002449, operation: 7 })
        f.dispatch(first)
        assert.equal(f.proof().op, 4)
        const pending = structuredClone(f.proof())
        f.dispatch(first)
        assert.deepEqual(f.proof(), pending)
        f.advance(999)
        const tooEarly = f.skillFrame(10300204, 2)
        f.dispatch(tooEarly)
        assert.equal(f.proof().op, 4)
        f.advance(1)
        f.dispatch(tooEarly)
        assert.equal(f.proof().op, 4, 'waiting does not turn a consumed early cast into a valid later one')
        f.advance(1)
        f.reconnect()
        f.dispatch(f.skillFrame(10300204, 1))
        assert.equal(f.proof().op, 4, 'the authored exact index is 2')
        f.dispatch(f.skillFrame(10300204, 2))
        assert.equal(f.proof().op, 5)
        f.dispatch(f.skillFrame(10300213))
        assert.equal(f.proof().op, 5)
        f.dispatch(f.elementFrame({ id: 103002450, operation: 3 }))
        assert.equal(f.proof().op, 5, 'existing-layer changes are not new owner outcomes')
        f.dispatch(f.elementFrame({ id: 103002450 }))
        assert.equal(f.proof().op, 7)
        f.advance(1999)
        reject()
        f.dispatch(f.skillFrame(10300204, 2))
        assert.equal(f.proof().op, 7)
        f.advance(1)
        f.dispatch(f.skillFrame(10300204, 2))
        assert.equal(f.proof().op, rule.ops.length)
        assert.equal(f.proof().source, profile.source)
        // Node8's one-second Wait runs in parallel with immediate StoryKillReq.
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(profile.scenes[1])
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === profile.train).passReward, '')
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
