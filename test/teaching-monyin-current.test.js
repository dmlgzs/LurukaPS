import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1090011,
    train: 309,
    hero: 109001,
    scenes: [6267, 6268],
    source: '636014d85d1e3073bad60de79d32955482fdf41929bf8351142dc611aaa620ee',
}

test('current monyin teaching retains two independent skill counters through reconnect before its wait and ordinary battle', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.sourceSha256, profile.source)
    assert.deepEqual(rule.ops, [
        {
            kind: 'all-of',
            count: 4,
            children: [
                { kind: 'skill', id: 10900112, index: 0, count: 2, stage: 0, challengeId: 10900111 },
                { kind: 'skill', id: 10900143, index: 0, count: 2, stage: 0, challengeId: 10900112 },
            ],
        },
        { kind: 'wait', milliseconds: 2000 },
    ])
    const malformed = structuredClone(rule)
    malformed.ops[0].children[1].id = malformed.ops[0].children[0].id
    assert.throws(
        () => currentTeachingReceipt(malformed, '1', { kind: 'skill', id: 10900112, index: 0, cast: '1' }),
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
        // Complete the second serialized child first. A sequence would lose
        // these observations, while an any-of would finish prematurely.
        const first = f.skillFrame(10900143)
        f.dispatch(first)
        assert.deepEqual(f.proof().child_counts, [0, 1])
        const saved = structuredClone(f.proof())
        f.dispatch(first)
        assert.deepEqual(f.proof(), saved)
        f.advance(1)
        f.dispatch(f.skillFrame(10900143))
        assert.deepEqual(f.proof().child_counts, [0, 2])
        f.advance(1)
        f.dispatch(f.skillFrame(10900143))
        assert.equal(f.proof().count, 2, 'a completed child cannot satisfy its sibling')
        reject()
        f.reconnect()
        assert.deepEqual(f.proof().child_counts, [0, 2])
        f.dispatch(f.skillFrame(10900112, 1))
        assert.equal(f.proof().count, 2, 'the current listener checks subskill index as well as skill ID')
        f.dispatch(f.skillFrame(10900112))
        assert.deepEqual(f.proof().child_counts, [1, 2])
        reject()
        f.advance(1)
        f.dispatch(f.skillFrame(10900112))
        assert.equal(f.proof().op, rule.ops.length)
        assert.equal(f.proof().child_counts, undefined)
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
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
