import test from 'node:test'
import assert from 'node:assert/strict'
import { teachingProfileFixture, teachingProfileAssets } from './teaching-current-profiles-fixture.js'
import proofs from '../configs/battle-config/teaching-current-proof-ir.json' with { type: 'json' }
import kills from '../configs/battle-config/story-kill-rules.json' with { type: 'json' }

// Current exact graph6001 SHA:
// efe4cb4706f81d97ba36ff089fd7742556f5bd69652afeaf6df8f52e0d10bc7c.
// It uses ordinary monster departure, without StoryKillReq. Local guide
// input, break and effect execution are deliberately not simulated here.
test('current star-link teaching205 accepts its real trial skill and completes through normal damage without a synthetic story-kill request', () => {
    const f = teachingProfileFixture({ fsm: 6001, train: 205, hero: 107003, scenes: [615] })
    try {
        assert(!proofs.profiles.some((row) => row.battleFsmType === 6001))
        assert(!kills.profiles.some((row) => row.battleFsmType === 6001))
        assert.equal(f.state().storyCampaign.teaching_id, 205)
        assert.equal(f.actor().conf_id, 107003)
        assert(f.state().trialGroup.pets.length > 0)
        assert.throws(() => f.call('EndDungeonScene', { result: 3 }), /enemies are not defeated/)
        assert(!f.state().teachingRecords?.includes(205))
        const cast = f.dispatch(f.skillFrame(10700326))
        assert.equal(f.protocol.byName.get('CSProtoSkillStart').rsp, undefined, 'the current skill report is one-way')
        assert(!cast.some((packet) => packet.id === f.protocol.byName.get('CSProtoSkillStart').id))
        assert.equal(f.state().combat.skills[f.actor().guid].skill.skill_id, 10700326)
        f.killOrdinaryScene()
        assert(f.state().storyCampaign.completed_scenes.includes(615))
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().storyCampaign.status, 3)
        assert.equal(f.state().teachingRecords.filter((id) => id === 205).length, 1)
        f.call('EndDungeonScene', { result: 3 })
        assert.equal(f.state().teachingRecords.filter((id) => id === 205).length, 1)
        assert.equal(
            f.store.db
                .prepare('SELECT count(*) AS n FROM request_log WHERE message_id=?')
                .get(f.protocol.byName.get('CSProtoStoryKill').id).n,
            0,
        )
        f.call('CampaignQuit')
        assert.deepEqual(teachingProfileAssets(f.state()), f.initialAssets)
        assert.equal(f.tables.get('train_task').find((row) => row.taskid === 205).passReward, '')
    } finally {
        f.store.close()
    }
})
