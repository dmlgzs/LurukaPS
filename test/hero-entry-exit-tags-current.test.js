import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { arenaSkillLogic } from '../src/kibo-arena-attributes.js'
import { achievementCatalogue } from '../src/achievements.js'
import { countAcceptedSkillUse } from '../src/accepted-skill-use.js'

test('hero entry and exit casts use current logic tags rather than slot numbers and preserve literal OR goals', () => {
    const f = petModelFixture('hero-entry-exit-tags-current'),
        state = () => f.state(),
        counts = () => state().heroSkillUseProgress.counts,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode
    try {
        assert([5030018, 5030019, 5030020].every((id) => achievementCatalogue(f.tables).rules.get(id).supported))
        let exitHero, entryHero
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [101003, 101008] })
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            exitHero = s.player.heros_info.heros.find((h) => h.conf_id === 101003)
            entryHero = s.player.heros_info.heros.find((h) => h.conf_id === 101008)
            // Independent qualified roster checkpoint, not a tutorial replay.
            group.heros = [exitHero, entryHero].map((h) => ({ hero_id: h.guid, pet_id: '0' }))
            group.control = exitHero.guid
            s.heroSkillUseProgress = { version: 1, counts: { 3: '7', 4: '9', 8: '49', 22: '49' } }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const exit = pairs(heroBattleConfig(f.tables, exitHero).skillList).get(201),
            entry = pairs(heroBattleConfig(f.tables, entryHero).skillList).get(203)
        assert.equal(arenaSkillLogic(f.tables, exit).skillTag, '8')
        assert.equal(arenaSkillLogic(f.tables, entry).skillTag, '22')
        const request = (hero, skill, counter, hint = 0) => ({
            unit_id: hero.guid,
            skill: { skill_id: skill, slot: hint },
            op_time: String(1800000000000 + counter),
            verify_info: {
                battle_index: String((BigInt(f.session.id) << 32n) | BigInt(counter)),
                op_time: String(1800000000000 + counter),
                related_index: '0',
                source_id: '0',
                source_type: 0,
            },
        })
        f.call('SkillStart', request(exitHero, exit, 1, 8))
        assert.equal(counts()[8], '49', 'tag8 is not a valid assertion of slot201')
        f.call('SkillStart', request(exitHero, entry, 2))
        assert.equal(counts()[22], '49', 'another hero owning a tagged skill does not authorize this actor')
        const first = request(exitHero, exit, 3)
        f.call('SkillStart', first)
        f.call('SkillStart', request(entryHero, entry, 4))
        assert.equal(counts()[8], '50')
        assert.equal(counts()[22], '50')
        assert.equal(state().achievements.entries[5030018]?.finishTime ?? 0, 0, 'OR does not sum two kinds to100')
        assert.equal(counts()[3], '7')
        assert.equal(counts()[4], '9')
        f.call('SkillStop', {
            unit_id: exitHero.guid,
            skill_id: String(exit),
            op_time: first.op_time,
            verify_info: { ...first.verify_info, related_index: first.verify_info.battle_index },
        })
        f.call('SkillStart', first)
        assert.equal(counts()[8], '50')
        f.store.transact(f.session.id, 0, (s) => {
            // Qualified prior count, not a100-cast replay.
            s.heroSkillUseProgress.counts[22] = '99'
        })
        const final = request(entryHero, entry, 5),
            before = structuredClone(state()),
            disk = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (type === notice && value.achievements.some((a) => a.id === 5030018 && a.count.includes(100))) {
                intercepted = true
                throw Error('hero-entry-tag-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => f.call('SkillStart', final), /hero-entry-tag-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        assert(f.call('SkillStart', final).some((p) => p.id === 9900))
        assert.equal(counts()[22], '100')
        assert(BigInt(state().achievements.entries[5030018].finishTime) > 0n)
        f.call('SkillStart', final)
        assert.equal(counts()[22], '100')
        f.call('AchievementReward', { u32: 5030018 })
        const saved = structuredClone(counts())
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(counts(), saved)
        assert(state().achievements.entries[5030018].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})

test('one accepted native cast advances its matched categories together under one replay marker', () => {
    // Isolated multi-tag receipt boundary; not a claim that the current hero
    // table contains a skill tagged both8 and22.
    const c = { id: 1, connectionKey: 'private-category-check', state: { world: { map_id: 100 } } },
        request = {
            op_time: '1800000000000',
            verify_info: { op_time: '1800000000000', battle_index: String((1n << 32n) | 1n) },
        },
        maximum = String(0xffffffffffffffffn),
        input = {
            field: 'progress',
            actor: '123',
            request,
            slots: [8, 22],
            readProgress: () => c.state.progress ?? { version: 1, counts: { 8: maximum, 22: '7' } },
            diagnose: (reason) => assert.fail(reason),
        }
    assert.equal(countAcceptedSkillUse(c, input), true)
    assert.deepEqual(c.state.progress.counts, { 8: maximum, 22: '8' })
    const first = c.state.progress
    assert.equal(countAcceptedSkillUse(c, input), false)
    assert.equal(c.state.progress, first, 'a saturated first category must not break atomic multi-category dedup')
})
