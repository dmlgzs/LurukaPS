import test from 'node:test'
import assert from 'node:assert/strict'
import { abyssFixture } from './abyss-fixture.js'
import { currentTeachingFsmFixture } from './teaching-current-fsm-fixture.js'

function checkCooldowns(protocol, frames, expected, copies) {
    const packets = frames
        .filter((p) => p.id === 10800)
        .map((p) => protocol.decode(protocol.byId.get(10800).rsp, p.payload))
    assert.deepEqual(packets.map((p) => p.guid).sort(), Array(copies).fill(expected).flat().sort())
    for (const p of packets) {
        assert.ok(p.skill_info.length)
        assert.ok(p.skill_info.every((s) => s.cd === 0 && s.begin_time === '0' && s.cd_time_p === '0'))
    }
    if (copies) assert.ok(packets.some((p) => p.skill_info.some((s) => s.segment > 0)))
    if (copies === 2) {
        const cut = frames.findIndex(
            (p) => p.id === 9103 && [49, 256].includes(protocol.decode(protocol.byId.get(9103).rsp, p.payload).cmd),
        )
        assert.ok(cut > 0)
        assert.equal(frames.slice(0, cut).filter((p) => p.id === 10800).length, expected.length)
    }
}

test('11451 and 11457 refresh current copies only, 9506 preserves the room', (t) => {
    const f = abyssFixture('entry-abyss-cooldowns')
    t.after(() => f.store.close())
    const start = f.call('AbyssChallenge', f.request())
    const run = f.state().abyssRun,
        first = run.challenges[0].heros[0].hero
    const ids = [first.hero_guid, first.pet_guid]
    checkCooldowns(f.p, start, ids, 2)
    checkCooldowns(f.p, f.call('EnterDungeonScene', { scene_id: run.map_id }), ids, 0)
    checkCooldowns(f.p, f.call('AbyssChallengeRetry'), ids, 2)
})

test('11002 waits for the teaching formation and 9501 resets only its retained actors', (t) => {
    const f = currentTeachingFsmFixture(205)
    t.after(() => f.store.close())
    const trial = f.state().trialGroup,
        ids = [...trial.heroes, ...trial.pets].map((x) => x.guid)
    checkCooldowns(f.protocol, f.entryPackets, ids, 0)
    checkCooldowns(f.protocol, f.rosterPackets, ids, 1)
    checkCooldowns(f.protocol, f.call('TrialGroupChange', { open: true, trial_id: f.scene.trialsId }), ids, 0)
    f.edit((s) => {
        s.storyCampaign.status = 4
    })
    const retry = f.call('CampaignRestart')
    if (f.state().trialGroup) checkCooldowns(f.protocol, retry, ids, 2)
    else {
        checkCooldowns(f.protocol, retry, ids, 0)
        checkCooldowns(f.protocol, f.call('TrialGroupChange', { open: true, trial_id: f.scene.trialsId }), ids, 1)
    }
    checkCooldowns(f.protocol, f.call('CampaignRestart'), ids, 0)
})
