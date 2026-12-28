import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import { currentTeachingReceipt } from '../src/current-teaching-proof.js'
import { ErrorCode } from '../src/error-codes.js'

const profile = {
    fsm: 1090021,
    train: 320,
    hero: 109002,
    scenes: [6289, 6290],
    source: '90c14b4023d06f124cb59e24ea47ba3d7523f1982775fa7d2f2b793a0245cda5',
}

test('current Xiaer teaching accepts one of the three real target hits across retry preparation, then requires the second skill index and terminal wait', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.deepEqual(
        rule.ops[1].children.map((child) => [child.kind, child.id, child.executorTypes]),
        [
            ['element', 109002045, [14]],
            ['element', 109002116, [14]],
            ['element', 109002155, [14]],
        ],
    )
    const broken = structuredClone(rule)
    delete broken.ops[1].children[2].elementContract
    assert.throws(
        () => currentTeachingReceipt(broken, '1', { kind: 'element', element: { uniqueId: '1' } }),
        (error) => error.code === ErrorCode.GameConfig,
        'all alternatives need contracts, even an unselected one',
    )
    const f = teachingProfileFixture(profile),
        hit = (id, extra = {}) => f.elementFrame({ id, receiver: 'enemy', executor: 'enemy', ...extra }),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        }
    try {
        reject()
        const early = hit(109002045)
        f.dispatch(early)
        assert.equal(f.proof().op, 0, 'a target hit cannot skip the initial cast')
        const cast = f.nowMs()
        f.dispatch(f.skillFrame(10900241))
        assert.equal(f.proof().op, 1)
        const pending = structuredClone(f.proof())
        f.dispatch(early)
        f.dispatch(f.elementFrame({ id: 109002045 }))
        assert.deepEqual(f.proof(), pending, 'old events and a Hero executor do not satisfy a Monster predicate')
        f.dispatch(hit(109002155, { operation: 10, uid: 979001 }))
        f.dispatch(hit(109002155, { uid: 979001 }))
        assert.equal(f.proof().op, 1, 'remote reconstruction is not a local hit')
        // The authored4s timeout returns through a buff-only node, not a
        // multi-hit counter. The same one-event predicate remains pending.
        f.advance(5000)
        f.reconnect()
        const accepted = hit(109002116)
        f.dispatch(accepted)
        assert.equal(f.proof().op, 2, 'one actual alternative completes the shared result; all three are not required')
        const after = structuredClone(f.proof())
        f.dispatch(accepted)
        assert.deepEqual(f.proof(), after)
        reject()
        f.dispatch(f.skillFrame(10900241, 0))
        assert.equal(f.proof().op, 2, 'the second stage requires exact index1')
        f.dispatch(f.skillFrame(10900241, 1, cast))
        assert.equal(f.proof().op, rule.ops.length)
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
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === profile.train).length, 1)
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
    } finally {
        f.store.close()
    }
})
