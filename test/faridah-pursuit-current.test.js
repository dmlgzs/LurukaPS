import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Faridah counts actual direct and passive pursuit-buff executions including incoming combines, with atomic milestones', () => {
    const f = petModelFixture('faridah-pursuit-current'),
        state = () => f.state(),
        total = () => state().faridahPursuitProgress?.counts[16059] ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030058,
        target = f.tables.find('achievement', goal).param
    let ms = 1800000000000,
        index = 10,
        elementId = 100
    f.game.clock = () => Math.floor(ms / 1000)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [111001, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 111001),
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
        f.call('MapLoadFinish')
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 111001),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            native = (n = ++index) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
            uid = (n) => String((BigInt(f.session.id) << 32n) | (60000n << 16n) | BigInt(n)),
            event = (overrides = {}) => ({
                id: uid(++elementId),
                op: 1,
                skill: 11100101,
                ordinal: 2,
                behavior: -353804442,
                related: native(),
                verification: native(),
                actor: hero,
                config: 111001054,
                type: 1,
                fromType: 1,
                ...overrides,
            }),
            packet = (events) => {
                const dictionary = [],
                    ref = (value) => {
                        const text = String(value)
                        if (!dictionary.includes(text)) dictionary.push(text)
                        return dictionary.indexOf(text) + 1
                    }
                const rows = events.map((row) => ({
                    element_info: {
                        op: row.op,
                        tar_id: String(ref(row.actor.guid)),
                        uniqueId: String(ref(row.id)),
                        ...(row.parent ? { parentUniqueId: String(ref(row.parent)) } : {}),
                        buff: {
                            cfg_id: ref(row.config),
                            attacker_id: String(ref(row.actor.guid)),
                            executor_id: String(ref(row.actor.guid)),
                            source_id: String(ref(row.actor.guid)),
                            creator_id: String(ref(row.actor.guid)),
                            from_type: row.fromType,
                            from_params: row.skill,
                            skill_index: row.ordinal,
                            begin_time: '0',
                            layer: 6,
                        },
                        verify_info: {
                            battle_index: row.verification,
                            related_index: String(ref(row.related)),
                            op_time: '0',
                            source_type: row.type,
                            source_id: String(row.behavior),
                        },
                    },
                }))
                return { base_time: String(++ms), uint64_dic: dictionary, battle_info: rows }
            },
            report = (...events) => f.call('BattleInfoReduce', packet(events))
        f.call('SkillStart', { unit_id: hero.guid, skill: { skill_id: 11100101, index: 1 }, op_time: String(ms) })
        assert.equal(total(), '0', 'raw requested index is not execution evidence')
        report(event({ ordinal: 0 }))
        report(event({ behavior: 0 }))
        report(event({ actor: other }))
        report(event({ op: 10 }))
        assert.equal(total(), '0')
        const first = event(),
            sqlBefore = disk()
        report(first)
        assert.equal(total(), '1', 'the previously missed first-pursuit ordinal2 is a real self-injection')
        assert.deepEqual(disk(), sqlBefore)
        const once = structuredClone(state().faridahPursuitProgress)
        report(first)
        assert.deepEqual(state().faridahPursuitProgress, once)
        const combined = event({ id: first.id, op: 7, ordinal: 1, behavior: 53671109 })
        report(combined)
        assert.equal(total(), '2', 'incoming Combine7 with the same live UID and capped layer6 is a new execution')
        report(combined)
        assert.equal(total(), '2')
        const parent = event({ id: uid(200), config: 111001589, skill: 11100161, ordinal: 0, behavior: 44 })
        report(parent)
        assert.equal(total(), '2', 'registering the passive trigger does not release a pursuit')
        const missing = event({
            type: 2,
            fromType: 3,
            skill: 11100161,
            ordinal: 0,
            parent: uid(201),
            related: parent.verification,
        })
        report(missing)
        assert.equal(total(), '2')
        const passive = event({
            op: 7,
            type: 2,
            fromType: 3,
            skill: 11100161,
            ordinal: 0,
            parent: parent.id,
            related: parent.verification,
            behavior: 200,
        })
        report(passive)
        assert.equal(total(), '3', 'BeforeSkill11100105 effect can count without inventing a hit or raw index')
        f.store.transact(f.session.id, 0, (s) => {
            s.world.bulletSourceEpoch = (s.world.bulletSourceEpoch ?? 0) + 1
            delete s.combat.elements[first.id]
        })
        report(passive)
        assert.equal(total(), '3', 'the same connection keeps native execution receipts across scene epochs')
        f.store.transact(f.session.id, 0, (s) => {
            s.faridahPursuitProgress = {
                ...s.faridahPursuitProgress,
                counts: { ...s.faridahPursuitProgress.counts, 16059: String(target - 1) },
            }
        })
        const final = packet([event({ op: 7, skill: 11100102, ordinal: 3, behavior: 1123353790 })]),
            before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((row) => row.id === goal && row.count[0] === target)) {
                intercepted = true
                throw Error('faridah-pursuit-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', final), /faridah-pursuit-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target))
        assert.equal(state().faridahPursuitProgress.noticeRevision, 1)
        assert.equal(JSON.parse(disk().state).faridahPursuitProgress.counts[16059], String(target))
        assert(
            packets.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((r) => r.id === goal),
            ),
        )
        f.call('BattleInfoReduce', final)
        assert.equal(total(), String(target))
        f.call('AchievementReward', { u32: goal })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
