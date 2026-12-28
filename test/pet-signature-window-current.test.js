import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { evaluateCurrentFinishCondition } from '../src/finish-condition-service.js'
import { parseRewards } from '../src/rewards.js'

test('accepted pet signatures satisfy the native millisecond window without replay or reconnect history', () => {
    const f = petModelFixture('pet-signature-window-current'),
        encode = f.protocol.encode
    let session = f.session,
        ms = 1800000000000
    f.game.clock = () => Math.floor(ms / 1000)
    f.game.arenaClockMs = () => ms
    const call = (name, r = {}) => f.call(name, r, session),
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id)
    try {
        const model = achievementCatalogue(f.tables),
            id = 5030001,
            rule = model.rules.get(id)
        assert(rule.supported, 'current13082 source must be available')
        assert.equal(rule.conditionProgram.projection, 'boolean')
        f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const pet = f.owned(500001),
            manager = activeFormationManager(state()),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control
        call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
        const skill = state()
            .pets.find((p) => p.guid === pet.guid)
            .inherent_skills.find((s) => s.skill_slot === 206).skill_id
        f.store.transact(session.id, 0, (s) => {
            s.petSignatureUseProgress = { version: 1, counts: { 206: '10000' } }
            s.petHandbookCasts = { [pet.config_id]: 50 }
        })
        assert.equal(state().petSkillWindowProgress, undefined)
        assert.equal(
            evaluateCurrentFinishCondition(rule.conditionProgram, { tables: f.tables, state: state(), now: ms / 1000 })
                .complete,
            false,
            'lifetime uses and handbook counters contain no timing proof',
        )
        const request = (index) => ({
            unit_id: pet.guid,
            skill: { skill_id: skill },
            op_time: String(ms),
            verify_info: {
                battle_index: String((BigInt(session.id) << 32n) | BigInt(index)),
                related_index: '0',
                op_time: String(ms),
                source_type: 0,
                source_id: '0',
            },
        })
        const first = request(1)
        call('SkillStart', first)
        assert.equal(state().petSkillWindowProgress.best[5], 1)
        const recorded = structuredClone(state().petSkillWindowProgress)
        call('SkillStart', first)
        call('SkillStop', {
            unit_id: pet.guid,
            skill_id: String(skill),
            op_time: first.op_time,
            verify_info: { ...first.verify_info, related_index: first.verify_info.battle_index },
        })
        call('SkillStart', first)
        assert.deepEqual(state().petSkillWindowProgress, recorded)
        ms += 5001
        call('SkillStart', request(2))
        assert.equal(state().petSkillWindowProgress.best[5], 1, '5001ms cannot combine the old cast')
        ms += 999
        call('SkillStart', request(3))
        assert.equal(state().petSkillWindowProgress.best[5], 2)
        const beforeSkew = structuredClone(state().petSkillWindowProgress),
            backward = request(4)
        backward.op_time = String(ms - 1)
        backward.verify_info.op_time = backward.op_time
        call('SkillStart', backward)
        assert.deepEqual(state().petSkillWindowProgress, beforeSkew, 'a backward timestamp cannot create window points')
        const scope = structuredClone(state().petSkillWindowProgress.scope)
        session = {}
        call('EnterGame', { open_id: f.name })
        call('MapLoadFinish')
        ms += 1
        call('SkillStart', request(1))
        assert.notDeepEqual(state().petSkillWindowProgress.scope, scope)
        assert.equal(
            state().petSkillWindowProgress.samples.length,
            1,
            'a reconnect cannot supply the missing third cast',
        )
        assert.equal(state().achievements.entries[id]?.finishTime ?? 0, 0)
        f.store.transact(session.id, 0, (s) => {
            s.petSignatureUseProgress.counts[206] = '18446744073709551615'
        })
        ms += 3999
        call('SkillStart', request(2))
        ms += 1001
        const final = request(3),
            before = structuredClone(state()),
            saved = sql(),
            pending = f.store.pending.get(session.id)
        const notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === notice && data.achievements.some((a) => a.id === id && a.count[0] === 1)) {
                intercepted = true
                throw Error('pet-window-notice-failed')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => call('SkillStart', final), /pet-window-notice-failed/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(f.store.pending.get(session.id), pending)
        f.protocol.encode = encode
        const packets = call('SkillStart', final)
        assert.equal(state().petSkillWindowProgress.best[5], 3, 'the exact5000ms boundary is included')
        assert.equal(
            state().petSignatureUseProgress.counts[206],
            '18446744073709551615',
            'a saturated lifetime count does not discard a newly accepted timed cast',
        )
        const achievement = packets
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === id)
        assert.deepEqual(achievement.count, [1])
        assert(BigInt(achievement.finish_time) > 0n)
        assert.equal(
            packets.some((p) => p.id === 11100),
            false,
            'SkillStart remains a no-reply report',
        )
        assert.equal(
            committedPlayer(f.store, session.id).persisted.petSkillWindowProgress.best[5],
            3,
            'the first achieved window is durable immediately',
        )
        const reward = call('AchievementReward', { u32: id }).find((p) => p.id === 9902)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(id).reward))
        const player = structuredClone(state().player)
        call('AchievementReward', { u32: id })
        assert.deepEqual(state().player, player)
        session = {}
        call('EnterGame', { open_id: f.name })
        assert.equal(state().petSkillWindowProgress.best[5], 3)
        assert(state().achievements.entries[id].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
