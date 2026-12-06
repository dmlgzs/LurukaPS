import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Terara counts actual derived-control healing from the current slot2 without treating the heavy button or other heroes as that source', () => {
    const f = petModelFixture('terara-heal-current'),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030054,
        target = f.tables.find('achievement', goal).param
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16055 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [108001, 107002, 109002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 108001),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const ana = state().player.heros_info.heros.find((h) => h.conf_id === 108001),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            reserve = state().player.heros_info.heros.find((h) => h.conf_id === 109002),
            vitals = (id) => state().player.heros_info.battle_infos.find((h) => h.hero_id === id)
        let stamp = 1800000000000n
        const report = (source, to, amount, index, skill = 10800110) =>
            f.call('BattleInfoReduce', {
                base_time: String(++stamp),
                uint64_dic: [source, to, String(skill)],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: amount, dmg_inc_id: index, skill_id: 3 } },
                ],
            })
        const deficit = (id, amount) => {
            const before = vitals(id).hp
            report(other.guid, id, -amount, 10000 + Number(stamp % 10000n), 10700210)
            assert.equal(vitals(id).hp, before - amount)
        }
        const initial = vitals(other.guid).hp
        deficit(other.guid, 30)
        report(ana.guid, other.guid, 10, 1, 10800112)
        report(other.guid, other.guid, 10, 2)
        report('0', other.guid, 1, 3)
        assert.equal(
            state().teraraHealProgress,
            undefined,
            'the separate heavy button, system healing and other heroes are not the derived-control source',
        )
        deficit(reserve.guid, 2)
        report(ana.guid, reserve.guid, 2, 4)
        assert.equal(state().teraraHealProgress, undefined, 'off-formation target is not the current team')
        report(ana.guid, other.guid, 2147483647, 5)
        assert.equal(vitals(other.guid).hp, initial)
        assert.equal(state().teraraHealProgress.total, '9', 'overheal counts only actual HP restored')
        const counted = structuredClone(state().teraraHealProgress)
        report(ana.guid, other.guid, 2147483647, 5)
        report(ana.guid, other.guid, 20, 6)
        assert.deepEqual(state().teraraHealProgress, counted, 'retry and full HP add no restoration')
        deficit(ana.guid, 3)
        report(ana.guid, ana.guid, 1, 7, 10800110)
        assert.equal(state().teraraHealProgress.total, '10', 'the current slot2 derived-heal control can restore self')
        f.store.transact(f.session.id, 0, (s) => {
            s.teraraHealProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16055,
                heroId: 108001,
                total: String(target - 2),
                revision: 2,
                noticeRevision: 0,
            }
        })
        const saved = disk()
        report(ana.guid, ana.guid, 1, 8)
        assert.equal(state().teraraHealProgress.total, String(target - 1))
        assert.deepEqual(disk(), saved, 'ordinary healing retains deferred SQL')
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('terara-heal-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(ana.guid, ana.guid, 1, 9), /terara-heal-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(ana.guid, ana.guid, 1, 9)
        assert(
            packets.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === goal),
            ),
        )
        assert.equal(state().teraraHealProgress.total, String(target))
        assert.equal(state().teraraHealProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).teraraHealProgress.total, String(target))
        report(ana.guid, ana.guid, 1, 9)
        assert.equal(state().teraraHealProgress.total, String(target))
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().teraraHealProgress.total, String(target))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
