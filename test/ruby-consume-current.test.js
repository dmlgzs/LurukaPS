import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'

test('current Ruby consumption needs a native direct source plus the following real pool debit and commits an atomic milestone', () => {
    const f = petModelFixture('ruby-consume-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        total = () => state().rubyConsumeProgress.total,
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        native = (n) => String((BigInt(f.session.id) << 32n) | BigInt(n)),
        uid = (n) => String((BigInt(f.session.id) << 32n) | (60000n << 16n) | BigInt(n))
    let hero,
        ms = 1800000000000,
        counter = 20,
        serial = 100
    try {
        assert(achievementCatalogue(f.tables).rules.get(5030065).supported)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [103002] })
            hero = s.player.heros_info.heros.find((h) => h.conf_id === 103002)
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [{ hero_id: hero.guid, pet_id: '0' }]
            group.control = hero.guid
            // Trusted checkpoint: no1000-shot, full-story or input matrix replay.
            s.rubyConsumeProgress = {
                version: 1,
                ownerId: s.player.basic_info.id,
                condition: 16066,
                heroId: 103002,
                total: '999',
                revision: 0,
                noticeRevision: 0,
            }
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const pool = uid(1),
            display = uid(2),
            source = (extra = {}) => ({
                op: 1,
                id: uid(++serial),
                config: 103002049,
                layer: 1,
                skill: 10300201,
                ordinal: 1,
                behavior: 1409591128,
                related: native(++counter),
                verification: native(++counter),
                ...extra,
            }),
            report = (...events) => {
                const dictionary = [],
                    ref = (value) => {
                        const text = String(value)
                        if (!dictionary.includes(text)) dictionary.push(text)
                        return String(dictionary.indexOf(text) + 1)
                    }
                const rows = events.map((e) => ({
                    element_info: {
                        op: e.op,
                        tar_id: ref(hero.guid),
                        uniqueId: ref(e.id),
                        ...(e.op === 2
                            ? {}
                            : {
                                  buff: {
                                      ...(e.config
                                          ? {
                                                cfg_id: Number(ref(e.config)),
                                                attacker_id: ref(hero.guid),
                                                executor_id: ref(hero.guid),
                                                creator_id: ref(hero.guid),
                                                source_id: ref(hero.guid),
                                            }
                                          : {}),
                                      ...(e.layer === undefined ? {} : { layer: e.layer }),
                                      ...(e.skill
                                          ? { from_type: 1, from_params: e.skill, skill_index: e.ordinal }
                                          : {}),
                                  },
                              }),
                        ...(e.verification
                            ? {
                                  verify_info: {
                                      battle_index: e.verification,
                                      related_index: ref(e.related),
                                      source_id: String(e.behavior),
                                      source_type: 1,
                                      op_time: '0',
                                  },
                              }
                            : {}),
                    },
                }))
                return f.call('BattleInfoReduce', {
                    base_time: String(++ms),
                    uint64_dic: dictionary,
                    battle_info: rows,
                })
            },
            change = (layer, id = pool) => ({ op: 3, id, ...(layer === undefined ? {} : { layer }) })
        report(source())
        assert.equal(total(), '999', 'a source marker with no observed pool is not ammunition')
        report({ op: 1, id: pool, config: 103002047, layer: 2 })
        report(source({ behavior: 0 }), change(1))
        assert.equal(total(), '999')
        report(change(2))
        report(source(), { op: 1, id: uid(3), config: 103002283, layer: 1 }, change(1))
        assert.equal(
            total(),
            '999',
            'an intervening effect invalidates the cause rather than borrowing a nearby decrement',
        )
        report(change(2), { op: 1, id: display, config: 103002087, layer: 2 })
        const displayOnly = source()
        report(displayOnly, change(1, display), { op: 2, id: displayOnly.id })
        assert.equal(total(), '999', 'HUD mirrors and source expiry are not consumption')
        const retired = source()
        report(retired)
        const nextCast = native(++counter)
        f.call('SkillStart', {
            unit_id: hero.guid,
            skill: { skill_id: 10300212 },
            op_time: String(ms),
            verify_info: {
                battle_index: nextCast,
                op_time: String(ms),
                related_index: '0',
                source_type: 0,
                source_id: '0',
            },
        })
        report(change(1))
        assert.equal(total(), '999', 'a new cast cannot lend its reload/cleanup change to the previous source')
        report(change(2))
        const first = source(),
            before = structuredClone(state()),
            disk = sql(),
            pending = f.store.pending.get(f.session.id),
            schema = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === schema && value.achievements.some((r) => r.id === 5030065 && r.count[0] === 1000)) {
                intercepted = true
                throw Error('ruby-consume-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => report(first, change(1)), /ruby-consume-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), disk)
        assert.equal(f.store.pending.get(f.session.id), pending)
        report(first)
        assert.equal(total(), '999', 'the marker alone remains unconfirmed across packets')
        report(first)
        const packets = report(change(1)),
            notice = packets
                .filter((p) => p.id === 9900)
                .flatMap((p) => f.protocol.decode(schema, p.payload).achievements)
                .find((r) => r.id === 5030065)
        assert.equal(total(), '1000')
        assert.deepEqual(notice.count, [1000])
        assert(BigInt(notice.finish_time) > 0n)
        assert.equal(JSON.parse(sql().state).rubyConsumeProgress.total, '1000')
        report(first, change(1))
        assert.equal(total(), '1000', 'source and repeated absolute snapshot cannot count a second time')
        report(source(), change(undefined))
        assert.equal(total(), '1001', 'the last real layer can be confirmed by the valid omitted-zero snapshot')
        f.call('AchievementReward', { u32: 5030065 })
        const cold = {}
        f.call('EnterGame', { open_id: f.name }, cold)
        assert.equal(total(), '1001')
        assert(state().achievements.entries[5030065].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
