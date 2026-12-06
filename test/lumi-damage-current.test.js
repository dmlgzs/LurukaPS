import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import {
    qualifyCurrentCombatWorld,
    fundCurrentCombatActors,
    currentFixedGroup,
} from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { characterSummonDamageValue } from '../src/character-summon-damage.js'

test('the current charged-family item identifies Lumi damage without counting all hero items or rewriting Luruka history', () => {
    const f = petModelFixture('lumi-damage-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        goal = 5030055,
        target = f.tables.find('achievement', goal).param
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16056 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107001, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 107001),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: hero.guid, pet_id: '0' },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = hero.guid
            s.characterSummonDamageProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16057,
                heroId: 108002,
                total: '7',
                revision: 3,
                noticeRevision: 0,
            }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 107001),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            enemy = currentFixedGroup(f.tables, state(), 100, 25),
            oldHistory = structuredClone(state().characterSummonDamageProgress)
        assert.equal(characterSummonDamageValue(f.tables, state(), [16057, 500000]), 7)
        let createIndex = 0,
            reportTime = 1800000000000n
        const spawn = (owner, type, config, skill) => {
            const packets = f.call('CreateSummon', {
                    unit_id: owner,
                    summon_info: { summon_type: type, config_id: config, skill_id: skill, lv: 1, unit_id: '0' },
                    verify_info: { battle_index: String(++createIndex) },
                }),
                entry = f.protocol.byName.get('SCProtoCreateSummon'),
                packet = packets.find((p) => p.id === entry.id)
            assert(packet)
            return f.protocol.decode(entry.rsp, packet.payload).unit_id
        }
        const lumi = spawn(hero.guid, 2, 480056, 10700161),
            child = spawn(lumi, 3, 48005603, 48005603),
            anotherItem = spawn(hero.guid, 2, 480061, 10700112),
            wrongHero = spawn(other.guid, 2, 480056, 10700161)
        assert.equal(state().lumiDamageProgress, undefined, 'creation and owned assets are not damage history')
        f.store.transact(f.session.id, 0, (s) => {
            s.lumiDamageProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16056,
                heroId: 107001,
                total: String(target - 2),
                revision: 0,
                noticeRevision: 0,
            }
        })
        const report = (source, amount, index) =>
            f.call('BattleInfoReduce', {
                base_time: String(++reportTime),
                uint64_dic: [source, enemy.ids[0]],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: amount, dmg_inc_id: index } }],
            })
        const checkpoint = structuredClone(state().lumiDamageProgress)
        report(hero.guid, -1, 1)
        report(anotherItem, -1, 2)
        report(wrongHero, -1, 3)
        assert.deepEqual(state().lumiDamageProgress, checkpoint)
        assert.deepEqual(state().characterSummonDamageProgress, oldHistory)
        const saved = disk()
        report(lumi, -1, 4)
        assert.equal(state().lumiDamageProgress.total, String(target - 1))
        assert.deepEqual(disk(), saved, 'ordinary Lumi HP loss remains deferred')
        const counted = structuredClone(state().lumiDamageProgress)
        report(lumi, -1, 4)
        assert.deepEqual(state().lumiDamageProgress, counted)
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((a) => a.id === goal && a.count[0] === target)) {
                intercepted = true
                throw Error('lumi-damage-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(child, -1, 5), /lumi-damage-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(child, -1, 5),
            notice = packets.find(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === goal),
            )
        assert(notice)
        assert.equal(state().lumiDamageProgress.total, String(target))
        assert.equal(JSON.parse(disk().state).lumiDamageProgress.total, String(target))
        assert.equal(state().lumiDamageProgress.noticeRevision, 1)
        assert.deepEqual(state().characterSummonDamageProgress, oldHistory, 'existing v1 Luruka history is unchanged')
        assert(state().achievements.entries[goal].finishTime > 0)
        report(lumi, -1, 6)
        assert.equal(state().lumiDamageProgress.total, String(target + 1))
        assert.equal(state().lumiDamageProgress.noticeRevision, 1)
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().lumiDamageProgress.total, String(target + 1))
        assert.deepEqual(state().characterSummonDamageProgress, oldHistory)
        assert.equal(characterSummonDamageValue(f.tables, state(), [16057, 500000]), 7)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
