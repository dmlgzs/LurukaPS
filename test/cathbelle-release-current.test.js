import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, heroSkillSlotBindings } from '../src/battle.js'
import { achievementCatalogue } from '../src/achievements.js'

test('current Cathbelle release indices count fresh native starts without charging/other-stage proxies and persist atomic milestones', () => {
    const f = petModelFixture('cathbelle-release-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        count = () => state().cathbelleReleaseProgress.counts[16067],
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        goal = 5030066
    let hero, other
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [112001, 107002] })
            hero = s.player.heros_info.heros.find((h) => h.conf_id === 112001)
            other = s.player.heros_info.heros.find((h) => h.conf_id === 107002)
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [hero, other].map((h) => ({ hero_id: h.guid, pet_id: '0' }))
            group.control = hero.guid
            // Trusted historical checkpoint for a minimal milestone test;
            // this does not simulate or manufacture298 previous client casts.
            s.cathbelleReleaseProgress = {
                version: 1,
                ownerId: s.player.basic_info.id,
                counts: { 16067: '298' },
                noticeRevision: 0,
            }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        assert(String(heroBattleConfig(f.tables, hero).backupSkillList).split('|').includes('11200141'))
        assert(
            !heroSkillSlotBindings(f.tables, state(), hero).has(11200141),
            'release is a configured backup, not an equipped-input proxy',
        )
        const request = (actor, skill, index, counter) => ({
            unit_id: actor.guid,
            skill: { skill_id: skill, index },
            op_time: String(1800000000000 + counter),
            verify_info: {
                battle_index: String((BigInt(f.session.id) << 32n) | BigInt(counter)),
                op_time: String(1800000000000 + counter),
                related_index: '0',
                source_id: '0',
                source_type: 0,
            },
        })
        f.call('SkillStart', request(hero, 11200110, 3, 1))
        f.call('SkillStart', request(hero, 11200141, 0, 2))
        f.call('SkillStart', request(hero, 11200141, 1, 3))
        f.call('SkillStart', request(other, 11200141, 2, 4))
        assert.equal(count(), '298', 'charge start, both second-type releases and another hero do not count')
        const start = request(hero, 11200141, 2, 10),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((r) => r.id === goal && r.count[0] === 299)) {
                intercepted = true
                throw Error('cathbelle-release-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('SkillStart', start), /cathbelle-release-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.equal(f.store.pending.get(f.session.id), pending)
        f.call('SkillStart', start)
        assert.equal(count(), '299')
        f.call('SkillStart', start)
        assert.equal(count(), '299', 'same native execution is not counted again under another request sequence')
        const complete = request(hero, 11200141, 3, 11),
            packets = f.call('SkillStart', complete),
            notice = packets
                .filter((p) => p.id === 9900)
                .map((p) => f.protocol.decode(schema, p.payload))
                .flatMap((p) => p.achievements)
                .find((r) => r.id === goal)
        assert.equal(count(), '300')
        assert.deepEqual(notice.count, [300])
        assert(BigInt(notice.finish_time) > 0n)
        assert.equal(state().cathbelleReleaseProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).cathbelleReleaseProgress.counts[16067], '300')
        f.call('SkillStop', {
            unit_id: hero.guid,
            skill_id: '11200141',
            op_time: complete.op_time,
            verify_info: { ...complete.verify_info, related_index: complete.verify_info.battle_index },
        })
        assert.equal(count(), '300', 'completion/stop is not another release')
        f.call('AchievementReward', { u32: goal })
        assert(state().achievements.entries[goal].claimed)
        const cold = {}
        f.call('EnterGame', { open_id: f.name }, cold)
        assert.equal(count(), '300')
        f.call('SkillStart', request(hero, 11200141, 2, 1), cold)
        assert.equal(
            count(),
            '301',
            'a genuinely new connection can use its fresh native counter without resetting history',
        )
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
