import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('Maple second-stage self-marker counts unique actual casts and preserves atomic milestones', () => {
    const f = petModelFixture('maple-second-stage-current'),
        state = () => f.state(),
        total = () => state().mapleSecondStageProgress?.total ?? '0',
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        goal = 5030069,
        target = f.tables.find('achievement', goal).param
    let ms = 1800000000000,
        index = 10,
        elementId = 100
    f.game.clock = () => Math.floor(ms / 1000)
    try {
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [199008, 107002] })
            const hero = s.player.heros_info.heros.find((h) => h.conf_id === 199008),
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
        const hero = state().player.heros_info.heros.find((h) => h.conf_id === 199008),
            other = state().player.heros_info.heros.find((h) => h.conf_id === 107002),
            native = (n = ++index) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
            uid = (n) => String((BigInt(f.session.id) << 32n) | (60000n << 16n) | BigInt(n)),
            event = (overrides = {}) => ({
                id: uid(++elementId),
                op: 1,
                skill: 19900812,
                ordinal: 1,
                behavior: 1026811283,
                related: native(),
                verification: native(),
                actor: hero,
                config: 199008024,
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
        f.call('SkillStart', { unit_id: hero.guid, skill: { skill_id: 19900812, index: 1 }, op_time: String(ms) })
        assert.equal(total(), '0', 'requested index alone is not executed second-stage evidence')
        report(event({ ordinal: 0 }))
        report(event({ behavior: 0 }))
        report(event({ actor: other }))
        report(event({ op: 10 }))
        report(event({ op: 7 }))
        report(event({ fromType: 3 }))
        report(event({ config: 199008303, ordinal: 0 }))
        assert.equal(total(), '0', 'first-stage setup, wrong source, combine and remote playback do not count')
        const first = event(),
            sqlBefore = disk()
        report(first)
        assert.equal(total(), '1')
        assert.deepEqual(disk(), sqlBefore, 'ordinary accepted execution retains deferred persistence')
        const once = structuredClone(state().mapleSecondStageProgress)
        report(first)
        assert.deepEqual(state().mapleSecondStageProgress, once, 'identical native execution cannot repeat')
        report(event({ related: first.related }))
        assert.equal(total(), '1', 'another element execution from the same cast is still one second-stage release')
        report(event({ id: first.id }))
        assert.equal(total(), '2', 'Cover may reuse the live UID; a fresh native cast counts once')
        f.store.transact(f.session.id, 0, (s) => {
            s.world.bulletSourceEpoch = (s.world.bulletSourceEpoch ?? 0) + 1
            delete s.combat.elements[first.id]
        })
        report(event({ related: first.related }))
        assert.equal(total(), '2', 'same-connection cast receipts survive epoch/cache changes')
        f.store.transact(f.session.id, 0, (s) => {
            s.mapleSecondStageProgress = { ...s.mapleSecondStageProgress, total: String(target - 1), noticeRevision: 0 }
        })
        const threshold = event(),
            before = structuredClone(state()),
            persisted = disk(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((a) => a.id === goal && a.count[0] === target)) {
                intercepted = true
                throw Error('maple-second-stage-notice-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(threshold), /maple-second-stage-notice-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), persisted)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(threshold)
        assert.equal(total(), String(target))
        assert.equal(JSON.parse(disk().state).mapleSecondStageProgress.total, String(target))
        assert.equal(state().mapleSecondStageProgress.noticeRevision, 1)
        assert(
            packets.some(
                (p) => p.id === 9900 && f.protocol.decode(schema, p.payload).achievements.some((a) => a.id === goal),
            ),
        )
        const revision = state().mapleSecondStageProgress.revision
        report(event(), event())
        assert.equal(total(), String(target + 2))
        assert.equal(state().mapleSecondStageProgress.revision, revision + 1, 'one aggregate update per report')
        assert.equal(state().mapleSecondStageProgress.noticeRevision, 1, 'crossed target is not notified again')
        f.call('AchievementReward', { u32: goal })
        const player = structuredClone(state().player)
        f.call('AchievementReward', { u32: goal })
        assert.deepEqual(state().player, player)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(total(), String(target + 2))
        assert(state().achievements.entries[goal].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
