import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { savedRow } from './helpers/committed-player.js'

test('solo lethal hit blocks late healing, acknowledges both hits and leaves revival to 10721', () => {
    const f = petModelFixture('solo-heal-after-death')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const manager = activeFormationManager(f.state()),
            id = manager.groups.find((g) => g.id === manager.cur_group).control,
            vitals = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === id),
            report = (changes, index) =>
                f.call('BattleInfoReduce', {
                    base_time: String(1800000000000 + index),
                    uint64_dic: [id],
                    battle_info: changes.map((hp_change, i) => ({
                        hurt_info: { from_id: '1', tar_id: '1', hp_change, dmg_inc_id: index + i },
                    })),
                }),
            decode = (packets, protocol) =>
                f.protocol.decode(f.protocol.byId.get(protocol).rsp, packets.find((p) => p.id === protocol).payload)
        const hits = [-vitals().hp, 17],
            packets = report(hits, 1),
            update = decode(packets, 10009).infos.find((h) => h.uuid === id)
        assert.equal(update.hp, 0)
        assert.equal(update.alive_state, 1)
        assert.deepEqual(
            decode(packets, 10706).battle_info.map(({ hurt_info: h }) => [h.dmg_inc_id, h.cur_hp, h.from_hp]),
            [
                [1, 0, 0],
                [2, 0, 0],
            ],
        )
        report([9], 3)
        assert.equal(vitals().hp, 0)
        assert.equal(vitals().alive_state, 1)
        f.call('ReviveHero', { hero_uuid: id, revive_val: 29 })
        assert.equal(vitals().hp, 29)
        assert.equal(vitals().alive_state, 0)
        assert.deepEqual(
            decode(report(hits, 1), 10706).battle_info.map((row) => row.hurt_info.cur_hp),
            [29, 29],
        )
        assert.equal(vitals().hp, 29)
        report([2], 4)
        assert.equal(vitals().hp, 31)
    } finally {
        f.store.close()
    }
})

test('Anais healing counts effective living formation HP once, excludes system and other actors, and commits only milestones', () => {
    const f = petModelFixture('character-heal-current'),
        state = () => f.state(),
        disk = () => savedRow(f.store, f.session.id),
        encode = f.protocol.encode,
        goal = 5030067,
        target = f.tables.find('achievement', goal).param
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16068 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [112002, 107002, 109002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 112002),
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
        const ana = state().player.heros_info.heros.find((h) => h.conf_id === 112002),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            reserve = state().player.heros_info.heros.find((h) => h.conf_id === 109002),
            vitals = (id) => state().player.heros_info.battle_infos.find((h) => h.hero_id === id)
        let stamp = 1800000000000n
        const report = (source, to, amount, index, skill = 11200213) =>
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
        report(ana.guid, other.guid, 10, 1, 0)
        report(other.guid, other.guid, 10, 2)
        report('0', other.guid, 1, 3)
        assert.equal(state().characterHealProgress, undefined, 'generic/system/other actor healing is not Anais')
        deficit(reserve.guid, 2)
        report(ana.guid, reserve.guid, 2, 4)
        assert.equal(state().characterHealProgress, undefined, 'off-formation target is not the current team')
        report(ana.guid, other.guid, 2147483647, 5)
        assert.equal(vitals(other.guid).hp, initial)
        assert.equal(state().characterHealProgress.total, '9', 'overheal counts only actual HP restored')
        const counted = structuredClone(state().characterHealProgress)
        report(ana.guid, other.guid, 2147483647, 5)
        report(ana.guid, other.guid, 20, 6)
        assert.deepEqual(state().characterHealProgress, counted, 'retry and full HP add no restoration')
        deficit(ana.guid, 3)
        report(ana.guid, ana.guid, 1, 7, 11200203)
        assert.equal(state().characterHealProgress.total, '10', 'published internal normal stage can heal self')
        f.store.transact(f.session.id, 0, (s) => {
            s.characterHealProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16068,
                heroId: 112002,
                total: String(target - 2),
                revision: 2,
                noticeRevision: 0,
            }
        })
        const saved = disk()
        report(ana.guid, ana.guid, 1, 8)
        assert.equal(state().characterHealProgress.total, String(target - 1))
        assert.deepEqual(disk(), saved, 'ordinary healing retains deferred SQL')
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('character-heal-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(ana.guid, ana.guid, 1, 9), /character-heal-codec/)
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
        assert.equal(state().characterHealProgress.total, String(target))
        assert.equal(state().characterHealProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).characterHealProgress.total, String(target))
        report(ana.guid, ana.guid, 1, 9)
        assert.equal(state().characterHealProgress.total, String(target))
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().characterHealProgress.total, String(target))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
