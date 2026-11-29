import test from 'node:test'
import assert from 'node:assert/strict'
import current from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'

const profile = {
    fsm: 1070011,
    train: 307,
    hero: 107001,
    scenes: [6263, 6264],
    source: 'a4838e32a01a0a9618040652a14d79ecae6ca1c3ffc9bca55177014dd40566ec',
}

test('current Sifrea teaching counts authored movement shots, owner buffs, target damage and an owned ElfItem cast', () => {
    const rule = current.profiles.find((row) => row.battleFsmType === profile.fsm)
    assert.equal(rule.ops.find((op) => op.id === 48005603).skillProducer.sourceBinding.itemId, 480056)
    const f = teachingProfileFixture(profile),
        kill = () => f.call('StoryKill', { guid: f.targets().map((row) => row.uid) }),
        reject = () => {
            const before = structuredClone(f.state())
            assert.throws(kill)
            assert.deepEqual(f.state(), before)
        },
        summon = (owner, index) => {
            f.call('CreateSummon', {
                unit_id: owner,
                summon_info: { summon_type: 2, config_id: 480056, lv: 40 },
                verify_info: { battle_index: index, source_type: 1 },
                op_time: String(f.nowMs()),
            })
            const record = Object.values(f.state().combat.summons).find((row) => row.battle_index === index)
            assert(record)
            return record.unit_id
        },
        itemFrame = (id) =>
            f.frame('SkillStart', {
                unit_id: id,
                skill: { skill_id: 48005603, index: 0, begin_time: String(f.nowMs()) },
                verify_info: { battle_index: '9007199254740999', source_type: 1 },
                op_time: String(f.nowMs()),
            })
    try {
        reject()
        const first = f.skillFrame(10700102, 1)
        f.dispatch(first)
        const once = structuredClone(f.proof())
        f.dispatch(first)
        assert.deepEqual(f.proof(), once)
        f.advance(1)
        f.dispatch(f.skillFrame(10700103, 2))
        f.advance(999)
        reject()
        f.advance(1)
        f.dispatch(f.elementFrame({ id: 107001133, operation: 7 }))
        assert.equal(f.proof().op, 4)
        f.dispatch(f.elementFrame({ id: 107001285, receiver: 'enemy', executor: 'enemy' }))
        assert.equal(f.proof().source, profile.source)
        f.advance(1999)
        reject()
        f.advance(1)
        const pending = structuredClone(f.proof())
        f.dispatch(itemFrame(f.actor().guid))
        assert.deepEqual(f.proof(), pending, 'a hero cannot impersonate the authored item skill source')
        const orphan = summon('0', '9007199254740995')
        f.dispatch(itemFrame(orphan))
        assert.deepEqual(f.proof(), pending, 'an unowned item cannot establish the current trial observation')
        f.call('RemoveSummon', { unit_id: orphan, op_time: String(f.nowMs()) })
        const owned = summon(f.actor().guid, '9007199254740997'),
            last = itemFrame(owned)
        f.dispatch(last)
        assert.equal(f.proof().op, rule.ops.length)
        const accepted = structuredClone(f.proof())
        f.dispatch(last)
        assert.deepEqual(f.proof(), accepted)
        f.call('RemoveSummon', { unit_id: owned, op_time: String(f.nowMs()) })
        f.advance(1999)
        reject()
        f.advance(1)
        kill()
        f.call('EndDungeonScene', { result: 3 })
        assert(!f.state().teachingRecords?.includes(profile.train))
        f.nextScene(6264)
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
