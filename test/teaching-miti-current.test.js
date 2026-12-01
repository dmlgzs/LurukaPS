import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1080031,
    train: 317,
    hero: 108003,
    scenes: [6283, 6284],
    source: '0cee50b7f515d1c2e418ebb64a96776c6d573a27b9c33a0dd9f36939249f60e1',
}

test('current Miti teaching counts target injections and arms, expires and refreshes the authored skill window across reconnect before two-scene completion', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.ops[0].count, 3)
    assert.deepEqual(rule.ops[3].window, { milliseconds: 10000, resetTo: 2 })
    const malformed = structuredClone(rule)
    malformed.ops[3].window.resetTo = 0
    assert.throws(
        () => currentTeachingReceipt(malformed, '1', { kind: 'skill' }),
        (error) => error.code === ErrorCode.GameConfig,
        'a multi-hit condition cannot serve as a single-event arm',
    )
    const f = teachingProfileFixture(profile),
        hit = () => f.elementFrame({ id: 108003126, receiver: 'enemy', executor: 'enemy' }),
        burst = (operation = 1) => f.elementFrame({ id: 108003118, operation }),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(10800342))
        assert.equal(f.proof().op, 0, 'an unarmed skill cannot skip the target injections')
        const first = hit()
        f.dispatch(first)
        const once = structuredClone(f.proof())
        f.dispatch(first)
        assert.deepEqual(f.proof(), once)
        f.dispatch(hit())
        assert.equal(f.proof().count, 2)
        f.dispatch(hit())
        assert.equal(f.proof().op, 2)
        f.advance(1999)
        const early = burst()
        f.dispatch(early)
        assert.equal(f.proof().op, 2)
        f.advance(1)
        f.dispatch(early)
        assert.equal(f.proof().op, 2, 'a consumed early arm cannot be relabelled after the wait')
        const arm = burst()
        f.dispatch(arm)
        assert.equal(f.proof().op, 3)
        assert.equal(f.proof().window_until_ms, f.nowMs() + 10000)
        f.advance(10000)
        f.dispatch(f.skillFrame(10800342))
        assert.equal(f.proof().op, 2, 'timeout takes the authored return to the arm listener')
        assert.equal(f.proof().window_until_ms, undefined)
        const expired = structuredClone(f.proof())
        f.dispatch(arm)
        assert.deepEqual(f.proof(), expired, 'the old arm UID cannot reopen an expired window')
        reject()
        f.advance(1)
        f.dispatch(burst(7))
        const oldDeadline = f.proof().window_until_ms
        f.advance(9000)
        const refresh = burst()
        f.dispatch(refresh)
        assert.equal(f.proof().op, 3)
        assert.equal(f.proof().window_until_ms, oldDeadline + 9000)
        const refreshed = structuredClone(f.proof())
        f.dispatch(refresh)
        assert.deepEqual(f.proof(), refreshed, 'a duplicate refresh cannot extend the window')
        f.reconnect()
        assert.equal(f.proof().window_until_ms, refreshed.window_until_ms)
        f.advance(9000)
        f.dispatch(f.skillFrame(10800342))
        assert.equal(f.proof().op, rule.ops.length, 'fresh burst refresh preserves the later legitimate cast')
        assert.equal(f.proof().window_until_ms, undefined)
        f.advance(1999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(profile.scenes[1])
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }))
        f.killOrdinaryScene()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === profile.train).passReward, '')
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
