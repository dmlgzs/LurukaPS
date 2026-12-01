import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 5001,
    train: 204,
    hero: 109001,
    scenes: [604],
    source: '314d6b97e44614bc278eb287db7c50f1b19ffa18acfaabae5387090aa2679d09',
}

test('current dodge teaching requires freeze-frame injection reports and preserves completed counter rounds across a failed window', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.sourceSha256, profile.source)
    assert.deepEqual(
        rule.ops.filter((op) => op.window).map((op) => op.window),
        [
            { milliseconds: 3000, resetTo: 7, mode: 'count-before-timeout' },
            { milliseconds: 3000, resetTo: 9, mode: 'count-before-timeout' },
        ],
    )
    for (const op of rule.ops.filter((op) => op.kind === 'element')) {
        assert.equal(op.elementContract.sourceType, 'Azur.Core.MMap.ConfigTFreezeFrameElementParams')
        assert.equal(op.elementContract.elementType, 10)
        assert.equal(op.elementContract.runtimeIsLasting, false)
        assert.deepEqual(op.networkOperations, [1])
    }
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        inject = (id, other = {}) => f.dispatch(f.elementFrame({ id, executor: 'enemy', receiver: 'enemy', ...other })),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        f.dispatch(f.skillFrame(10900148, 1))
        assert.equal(f.proof().op, 2)
        f.advance(1000)
        f.dispatch(f.skillFrame(10900125))
        f.advance(1)
        f.dispatch(f.skillFrame(10900125))
        assert.equal(f.proof().op, 4)
        f.advance(1500)
        inject(109001012, { executor: 'hero' })
        inject(109001012, { operation: 10, uid: 980100 })
        inject(109001012, { uid: 980100 })
        inject(109001012, { operation: 7 })
        assert.equal(f.proof().op, 4)
        inject(109001012)
        f.dispatch(f.skillFrame(10900149, 1))
        f.advance(1)
        f.dispatch(f.skillFrame(10900149, 1))
        assert.equal(f.proof().op, 7)
        f.advance(1500)
        inject(109001363)
        assert.equal(f.proof().op, 8)
        const firstDeadline = f.proof().window_until_ms
        f.advance(1000)
        const partial = f.elementFrame({ id: 109001363, executor: 'enemy', receiver: 'enemy' })
        f.dispatch(partial)
        f.dispatch(partial)
        assert.equal(f.proof().count, 1)
        assert.equal(f.proof().window_until_ms, firstDeadline, 'same-element response hits do not refresh the window')
        f.advance(2000)
        inject(109001363)
        assert.equal(f.proof().op, 8)
        assert.equal(f.proof().count, 0, 'expired response becomes a new arm rather than completing the failed round')
        for (let i = 0; i < 2; i++) {
            f.advance(1)
            inject(109001363)
        }
        assert.equal(f.proof().op, 9)
        reject()
        f.advance(1)
        inject(109001363)
        assert.equal(f.proof().op, 10)
        f.advance(3001)
        inject(109001363)
        assert.equal(f.proof().op, 10, 'retry in the second round preserves the completed first round')
        assert.equal(f.proof().count, 0)
        f.reconnect()
        for (let i = 0; i < 2; i++) {
            f.advance(1)
            inject(109001363)
        }
        assert.equal(f.proof().op, 12)
        const early = f.elementFrame({ id: 109001364, executor: 'enemy', receiver: 'enemy' })
        f.dispatch(early)
        f.advance(2000)
        f.dispatch(early)
        assert.equal(f.proof().count, 0, 'the early future-stage UID stays consumed')
        for (let i = 0; i < 3; i++) inject(109001364)
        assert.equal(f.proof().op, rule.ops.length)
        f.advance(499)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
