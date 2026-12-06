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
import { enemyHpView } from '../src/enemy-hp-phases.js'

test('registered Luruka temporary summons and descendants add effective damage once, without promoting pets or direct skill carriers into summons', () => {
    const f = petModelFixture('character-summon-damage-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        goal = 5030056,
        target = f.tables.find('achievement', goal).param
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported, '16057 must use the shared finish engine')
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [108002, 107002], pet: true })
            const role = s.player.heros_info.heros.find((h) => h.conf_id === 108002),
                other = s.player.heros_info.heros.find((h) => h.conf_id === 107002),
                pet = s.pets[0],
                manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [
                { hero_id: role.guid, pet_id: pet.guid },
                { hero_id: other.guid, pet_id: '0' },
                { hero_id: '0', pet_id: '0' },
            ]
            group.control = role.guid
            role.pet_id = pet.guid
            pet.hero_id = role.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 108002),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            pet = state().pets[0],
            enemy = currentFixedGroup(f.tables, state(), 100, 25)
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
        const summon = spawn(hero.guid, 1, 310963, 10800213),
            descendant = spawn(summon, 3, 31096301, 31096301),
            directIndependent = spawn(hero.guid, 3, 10800213, 10800213),
            otherSummon = spawn(other.guid, 1, 310963, 10800213),
            petSummon = spawn(pet.guid, 1, 310963, 10800213)
        assert.equal(
            state().characterSummonDamageProgress,
            undefined,
            'granting, equipping and creating actors are not damage history',
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.characterSummonDamageProgress = {
                version: 1,
                ownerId: f.session.id,
                condition: 16057,
                heroId: 108002,
                total: String(target - 3),
                revision: 0,
                noticeRevision: 0,
            }
            // An ordinary companion's master binding is not a spell creator.
            s.combat.entities[pet.guid] = { uuid: pet.guid, owner_id: hero.guid, hp: 100, sp: 0, alive_state: 0 }
        })
        const report = (source, amount, damageIndex) =>
            f.call('BattleInfoReduce', {
                base_time: String(++reportTime),
                uint64_dic: [source, enemy.ids[0]],
                battle_info: [
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            hp_change: amount,
                            dmg_inc_id: damageIndex,
                            real_damage: -999999999,
                            cur_hp: 0,
                        },
                    },
                ],
            })
        const unchanged = structuredClone(state().characterSummonDamageProgress)
        report(hero.guid, -1, 1)
        report(directIndependent, -1, 2)
        report(otherSummon, -1, 3)
        report(petSummon, -1, 4)
        assert.deepEqual(state().characterSummonDamageProgress, unchanged)
        const currentSession = state().combat.summonSession
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonSession = 'retired-test-connection'
        })
        report(summon, -1, 5)
        assert.deepEqual(state().characterSummonDamageProgress, unchanged, 'retired connection records do not qualify')
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.summonSession = currentSession
        })
        const saved = disk()
        report(summon, -1, 6)
        assert.equal(state().characterSummonDamageProgress.total, String(target - 2))
        assert.deepEqual(disk(), saved, 'ordinary accepted damage keeps the existing deferred cadence')
        const counted = structuredClone(state().characterSummonDamageProgress)
        report(summon, -1, 6)
        assert.deepEqual(state().characterSummonDamageProgress, counted, 'the existing hurt receipt prevents a replay')
        report(descendant, -1, 7)
        assert.equal(state().characterSummonDamageProgress.total, String(target - 1))
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((a) => a.id === goal && a.count[0] === target)) {
                intercepted = true
                throw Error('character-summon-notice-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(descendant, -1, 8), /character-summon-notice-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(descendant, -1, 8),
            notice = packets.find(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === goal),
            )
        assert(notice)
        assert.equal(state().characterSummonDamageProgress.total, String(target))
        assert.equal(state().characterSummonDamageProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).characterSummonDamageProgress.total, String(target))
        assert(state().achievements.entries[goal].finishTime > 0)
        const hp = enemyHpView(enemy.definitions[0], state().combat.entities[enemy.ids[0]].hp).hp
        report(summon, -(hp + 1000), 9)
        assert.equal(state().characterSummonDamageProgress.total, String(target + hp), 'overkill uses accepted HP loss')
        assert.equal(
            state().characterSummonDamageProgress.noticeRevision,
            1,
            'post-target damage creates no new milestone',
        )
        const total = state().characterSummonDamageProgress.total
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
        assert.equal(state().characterSummonDamageProgress.total, total)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
