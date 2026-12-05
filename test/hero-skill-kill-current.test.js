import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroSkillSlotBindings } from '../src/battle.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'

test('accepted ultimate final blows drive HeroSkillKillEnemy once per enemy life with atomic rewards', () => {
    const f = petModelFixture('hero-skill-kill-current'),
        encode = f.protocol.encode
    const state = () => f.state(),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const model = achievementCatalogue(f.tables)
        assert(
            [5030026, 5030027, 5030028].every((id) => model.rules.get(id).supported),
            'current13091 source must be available',
        )
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            heroId = manager.groups.find((g) => g.id === manager.cur_group).control
        const pet = f.owned(500001)
        f.call('WearPet', { hero_guid: heroId, pet_guid: pet.guid })
        const hero = state().player.heros_info.heros.find((h) => h.guid === heroId),
            bindings = heroSkillSlotBindings(f.tables, state(), hero)
        const ultimate = [...bindings].find(([, slots]) => slots.has(4))?.[0],
            ordinary = [...bindings].find(([, slots]) => slots.has(1))?.[0]
        assert(ultimate && ordinary && ultimate !== ordinary)
        const enemy = currentFixedGroup(f.tables, state(), { minHp: 100, minSlots: 3 })
        assert.equal(state().heroSkillKillProgress, undefined, 'inventory and old combat state are not history')
        f.store.transact(f.session.id, 0, (s) => {
            s.heroSkillKillProgress = { version: 1, revision: 0, counts: { 4: '9' } }
        })
        const hit = (index, source, target, skill, amount) =>
            f.call('BattleInfoReduce', {
                base_time: '1800000000001',
                uint64_dic: [source, target, String(skill)],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', skill_id: '3', hp_change: amount, dmg_inc_id: index } },
                ],
            })
        hit(1, heroId, enemy.ids[0], ultimate, -1)
        assert.equal(state().heroSkillKillProgress.counts[4], '9', 'nonlethal ultimate damage is not a final blow')
        hit(2, pet.guid, enemy.ids[0], ultimate, -enemy.definitions[0].max_hp)
        assert.equal(
            state().heroSkillKillProgress.counts[4],
            '9',
            'pet final blows cannot borrow an ultimate skill identity',
        )
        hit(3, heroId, enemy.ids[1], ordinary, -enemy.definitions[1].max_hp)
        assert.equal(state().heroSkillKillProgress.counts[4], '9', 'ordinary attacks are not ultimate final blows')
        const before = structuredClone(state()),
            saved = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
        const notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === notice && data.achievements.some((a) => a.id === 5030026 && a.count[0] === 10)) {
                intercepted = true
                throw Error('skill-kill-notice-failed')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(
            () => hit(4, heroId, enemy.ids[2], ultimate, -enemy.definitions[2].max_hp),
            /skill-kill-notice-failed/,
        )
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        f.protocol.encode = encode
        const packets = hit(4, heroId, enemy.ids[2], ultimate, -enemy.definitions[2].max_hp)
        assert.equal(state().heroSkillKillProgress.counts[4], '10')
        assert.equal(state().heroSkillKillProgress.last.hero_id, heroId)
        assert.equal(state().heroSkillKillProgress.last.skill_id, ultimate)
        assert.equal(
            JSON.parse(sql().state).heroSkillKillProgress.counts[4],
            '10',
            'a new final-blow fact is durable immediately',
        )
        const achievement = packets
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === 5030026)
        assert.deepEqual(achievement.count, [10])
        assert(BigInt(achievement.finish_time) > 0n)
        hit(4, heroId, enemy.ids[2], ultimate, -enemy.definitions[2].max_hp)
        assert.throws(() => hit(4, heroId, enemy.ids[2], ultimate, -1), /Conflicting combat damage index/)
        hit(5, heroId, enemy.ids[2], ultimate, -1)
        assert.equal(state().heroSkillKillProgress.counts[4], '10', 'replays and later corpse hits do not count')
        const reward = f.call('AchievementReward', { u32: 5030026 }).find((p) => p.id === 9902)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(5030026).reward))
        const player = structuredClone(state().player)
        f.call('AchievementReward', { u32: 5030026 })
        assert.deepEqual(state().player, player)
        f.store.flushPending()
        assert.equal(JSON.parse(sql().state).heroSkillKillProgress.counts[4], '10')
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().heroSkillKillProgress.counts[4], '10')
        assert(state().achievements.entries[5030026].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
