import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'
import { committedPlayer } from './helpers/committed-player.js'

test('current accepted hero star skills use configured slots and unique verification counters with atomic achievements', () => {
    const f = petModelFixture('hero-skill-use-current'),
        state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        sequences = () => f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
        counts = () => state().heroSkillUseProgress.counts,
        originalEncode = f.protocol.encode
    try {
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            group = manager.groups.find((g) => g.id === manager.cur_group),
            hero = state().player.heros_info.heros.find((h) => h.guid === group.control),
            config = heroBattleConfig(f.tables, hero) || f.tables.find('hero', hero.conf_id),
            slots = pairs(config.skillList),
            star = slots.get(3),
            ultimate = slots.get(4),
            counter = (n) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
            request = (skill, index, time = '1800000000000') => ({
                unit_id: hero.guid,
                skill: { skill_id: skill },
                op_time: time,
                verify_info: {
                    battle_index: counter(index),
                    related_index: '0',
                    op_time: time,
                    source_type: 0,
                    source_id: '0',
                },
            })
        assert(star > 0 && ultimate > 0)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted prior counter checkpoint, not a100/1000/10000-cast replay.
            s.heroSkillUseProgress = { version: 1, counts: { 3: '99', 4: '0' } }
            s.achievements.entries[5030013] = { value: 1000, finishTime: 1799999000, claimed: true }
            s.achievements.entries[5030014] = { value: 9999, finishTime: 0, claimed: false }
        })
        const first = request(star, 1),
            before = state(),
            disk = sql(),
            seq = sequences(),
            type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        try {
            f.protocol.encode = function (t, data) {
                if (t === type && data.achievements.some((a) => a.id === 5030012 && a.count[0] === 100))
                    throw Error('hero-skill-progress-codec')
                return originalEncode.call(this, t, data)
            }
            assert.throws(() => f.call('SkillStart', first), /hero-skill-progress-codec/)
        } finally {
            f.protocol.encode = originalEncode
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(sequences(), seq)
        const packets = f.call('SkillStart', first),
            notice = packets.find((p) => p.id === 9900),
            row = decode(notice).achievements.find((a) => a.id === 5030012)
        assert.deepEqual(row.count, [100])
        assert(BigInt(row.finish_time) > 0n)
        assert.equal(counts()[3], '100')
        assert(state().achievements.entries[5030013].claimed)
        assert.equal(state().achievements.entries[5030014].value, 100)
        f.call('SkillStart', first)
        f.call('SkillStop', {
            unit_id: hero.guid,
            skill_id: String(star),
            op_time: first.op_time,
            verify_info: { ...first.verify_info, related_index: first.verify_info.battle_index },
        })
        f.call('SkillStart', first)
        assert.equal(counts()[3], '100', 'duplicate start remains duplicate after matching stop')
        f.call('SkillStart', request(ultimate, 3, '1800000000010'))
        assert.deepEqual(counts(), { 3: '100', 4: '1' })
        const ordinary = config.attackSkill || slots.get(2)
        assert(ordinary > 0)
        const misleading = request(ordinary, 4, '1800000000020')
        misleading.skill.slot = 3
        f.call('SkillStart', misleading)
        const foreign = request(star, 5, '1800000000030')
        foreign.verify_info.battle_index = String((BigInt(f.session.id + 1) << 32n) | 5n)
        f.call('SkillStart', foreign)
        f.call('SkillStart', { unit_id: hero.guid, skill: { skill_id: star } })
        assert.deepEqual(
            counts(),
            { 3: '100', 4: '1' },
            'ordinary, foreign and missing-provenance reports do not invent counts',
        )
        const model = achievementCatalogue(f.tables)
        assert([5030012, 5030013, 5030014, 5030015, 5030016, 5030017].every((id) => model.rules.get(id).supported))
        const reward = f
            .call('AchievementReward', { u32: 5030012 })
            .find((p) => p.id === f.protocol.byName.get('CSProtoAchievementReward').id)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(5030012).reward))
        assert(state().achievements.entries[5030012].claimed)
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.heroSkillUseProgress.counts, {
            3: '100',
            4: '1',
        })
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(counts(), { 3: '100', 4: '1' })
        // A new client/service entry may legitimately start its native counter at1.
        f.call('SkillStart', request(star, 1, '1800000000040'))
        assert.deepEqual(counts(), { 3: '101', 4: '1' })
    } finally {
        f.protocol.encode = originalEncode
        f.store.close()
    }
})
