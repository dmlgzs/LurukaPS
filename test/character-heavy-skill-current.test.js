import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, heroSkillSlotBindings, pairs } from '../src/battle.js'
import { arenaSkillLogic } from '../src/kibo-arena-attributes.js'
import { achievementCatalogue } from '../src/achievements.js'

test('current Shalle equipped heavy starts use shared native identities with atomic milestones and no backup-stage double count', () => {
    const f = petModelFixture('character-heavy-skill-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        count = () => state().characterSkillUseProgress.counts[16053],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    let shalle, other
    try {
        assert(achievementCatalogue(f.tables).rules.get(5030052).supported, '16053 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [109002, 107002] })
            shalle = s.player.heros_info.heros.find((h) => h.conf_id === 109002)
            other = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [shalle, other].map((h) => ({ hero_id: h.guid, pet_id: '0' }))
            group.control = shalle.guid
            // Trusted prior accepted starts, not a1000-cast or chapter replay.
            s.characterSkillUseProgress = { version: 1, ownerId: s.player.basic_info.id, counts: { 16053: '999' } }
            s.heroSkillUseProgress = { version: 1, counts: { 3: '7', 4: '9' } }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const config = heroBattleConfig(f.tables, shalle),
            heavy = pairs(config.skillList).get(2),
            otherHeavy = pairs(heroBattleConfig(f.tables, other).skillList).get(2),
            owned = heroSkillSlotBindings(f.tables, state(), shalle),
            backup = config.backupSkillList
                .split('|')
                .map(Number)
                .find((id) => arenaSkillLogic(f.tables, id)?.skillTag === '2' && !owned.has(id)),
            request = (hero, skill, counter) => ({
                unit_id: hero.guid,
                skill: { skill_id: skill },
                op_time: String(1800000000000 + counter),
                verify_info: {
                    battle_index: String((BigInt(f.session.id) << 32n) | BigInt(counter)),
                    op_time: String(1800000000000 + counter),
                    related_index: '0',
                    source_id: '0',
                    source_type: 0,
                },
            })
        assert.equal(arenaSkillLogic(f.tables, heavy).skillTag, '2')
        assert.equal(arenaSkillLogic(f.tables, otherHeavy).skillTag, '2')
        assert(owned.get(heavy).has(2))
        assert(backup)
        f.call('SkillStart', request(other, otherHeavy, 1))
        f.call('SkillStart', request(shalle, backup, 2))
        assert.equal(
            count(),
            '999',
            'another hero and backup-only heavy stages cannot stand in for an equipped Shalle start',
        )
        const start = request(shalle, heavy, 3),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === 5030052 && row.count[0] === 1000)) {
                intercepted = true
                throw Error('character-heavy-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('SkillStart', start), /character-heavy-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = f.call('SkillStart', start),
            notice = packets.find(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === 5030052),
            ),
            entry = f.protocol.decode(schema, notice.payload).achievements.find((a) => a.id === 5030052)
        assert.deepEqual(entry.count, [1000])
        assert(BigInt(entry.finish_time) > 0n)
        assert.equal(count(), '1000')
        assert.equal(state().characterSkillUseProgress.noticeRevision, 1)
        assert.equal(
            JSON.parse(disk().state).characterSkillUseProgress.counts[16053],
            '1000',
            'a notified milestone is durable immediately',
        )
        assert.deepEqual(state().heroSkillUseProgress.counts, { 3: '7', 4: '9' })
        f.call('SkillStart', start)
        f.call('SkillStop', {
            unit_id: shalle.guid,
            skill_id: String(heavy),
            op_time: start.op_time,
            verify_info: { ...start.verify_info, related_index: start.verify_info.battle_index },
        })
        f.call('SkillStart', start)
        assert.equal(count(), '1000')
        assert.equal(state().characterSkillUseProgress.noticeRevision, 1)
        f.call('AchievementReward', { u32: 5030052 })
        f.call('EnterGame', { open_id: f.name }, {})
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        assert(state().achievements.entries[5030052].claimed)
        const later = f.call('SkillStart', request(shalle, heavy, 1))
        assert.equal(count(), '1001', 'the native counter can restart only after a new accepted scene entry')
        assert.equal(state().characterSkillUseProgress.noticeRevision, 1)
        assert(
            !later.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === 5030052),
            ),
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
