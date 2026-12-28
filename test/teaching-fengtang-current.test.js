import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1990081,
    train: 323,
    hero: 199008,
    scenes: [6295, 6296],
    source: '149fd29ab69bb1295966bcb48e1a75c9242bed0cd30b2183a29a99266086cbb7',
}

test('current Fengtang teaching preserves after-finish sequential casts, both waits and the exact second skill segment before two-scene completion', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.deepEqual(
        rule.ops.map((op) => [op.kind, op.id, op.index, op.milliseconds]),
        [
            ['skill', 19900810, 0, undefined],
            ['skill', 19900804, 0, undefined],
            ['wait', undefined, undefined, 2000],
            ['skill', 19900810, 0, undefined],
            ['skill', 19900812, 1, undefined],
            ['wait', undefined, undefined, 2000],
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
        const early = f.skillFrame(19900804)
        f.dispatch(early)
        assert.equal(f.proof().op, 0)
        f.advance(1)
        const heavy = f.skillFrame(19900810)
        f.dispatch(heavy)
        assert.equal(f.proof().op, 1)
        f.dispatch(early)
        f.dispatch(heavy)
        assert.equal(
            f.proof().op,
            1,
            'neither early final attack nor repeated heavy can finish both sequential actions',
        )
        f.advance(1)
        f.dispatch(f.skillFrame(19900804))
        assert.equal(f.proof().op, 3)
        f.advance(1999)
        const earlyHeavy = f.skillFrame(19900810)
        f.dispatch(earlyHeavy)
        assert.equal(f.proof().op, 3)
        f.advance(1)
        f.dispatch(earlyHeavy)
        assert.equal(f.proof().op, 3)
        f.advance(1)
        f.reconnect()
        f.dispatch(f.skillFrame(19900810))
        assert.equal(f.proof().op, 4)
        f.dispatch(f.skillFrame(19900812, 0))
        assert.equal(f.proof().op, 4)
        f.dispatch(f.skillFrame(19900812, 1))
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
