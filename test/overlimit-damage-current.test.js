import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { achievementCatalogue } from '../src/achievements.js'
import catalogue from '../configs/current-break-catalog.json' with { type: 'json' }

test('accepted typed overlimit hurt counts events by element and total once per report with atomic milestones', () => {
    const f = petModelFixture('overlimit-damage-current'),
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        encode = f.protocol.encode,
        ordinary = Number(Object.keys(catalogue.elements).find((id) => catalogue.elements[id].config.damageType === 1)),
        fire = Number(
            Object.keys(catalogue.elements).find((id) => {
                const cfg = catalogue.elements[id].config
                return (
                    cfg.family === 'ConfigTDamageElementParams' &&
                    cfg.damageType === 10 &&
                    cfg.damageElementalType === 1
                )
            }),
        )
    try {
        assert(
            Array.from({ length: 10 }, (_, i) => 5030030 + i).every(
                (id) => achievementCatalogue(f.tables).rules.get(id).supported,
            ),
        )
        assert(fire > 0)
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            heroId = manager.groups.find((g) => g.id === manager.cur_group).control,
            hero = state().player.heros_info.heros.find((h) => h.guid === heroId),
            skill = pairs(heroBattleConfig(f.tables, hero).skillList).get(3),
            enemy = currentFixedGroup(f.tables, state(), { minHp: 100 }),
            target = enemy.ids[0]
        const report = (index, { element = true, free = false, hurt = {}, config = fire, twice = false } = {}) => {
            const rows = []
            if (element)
                rows.push({
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        parentUniqueId: '0',
                        buff: {
                            cfg_id: 4,
                            attacker_id: '1',
                            source_id: '1',
                            creator_id: '1',
                            executor_id: '2',
                            begin_time: '0',
                            layer: 1,
                            from_type: 1,
                            from_params: skill,
                        },
                        verify_info: {
                            source_type: 1,
                            source_id: '299087223',
                            op_time: '0',
                            battle_index: String(900 + index),
                            related_index: '0',
                        },
                    },
                })
            if (free) rows.push({ element_info: { op: 2, tar_id: '2', uniqueId: '3' } })
            rows.push({
                hurt_info: {
                    from_id: '1',
                    tar_id: '2',
                    skill_id: 5,
                    element_uniqueId: '3',
                    hp_change: -1,
                    dmg_inc_id: index,
                    ...hurt,
                },
            })
            if (twice) rows.push({ hurt_info: { ...rows.at(-1).hurt_info, dmg_inc_id: index + 1 } })
            return f.call('BattleInfoReduce', {
                base_time: '1800000000001',
                uint64_dic: [heroId, target, String(200 + index), String(config), String(skill)],
                battle_info: rows,
            })
        }
        assert.equal(state().overlimitDamageProgress, undefined)
        report(1, { element: false })
        assert.equal(
            state().overlimitDamageProgress,
            undefined,
            'raw hurt without its typed source does not infer overlimit',
        )
        report(6, { config: ordinary })
        assert.equal(state().overlimitDamageProgress, undefined, 'ordinary typed damage is not overlimit')
        f.store.transact(f.session.id, 0, (s) => {
            // Independent qualified historical counts, not a5000-hit replay.
            s.overlimitDamageProgress = {
                version: 1,
                counts: { 0: '4998', 1: '998', 6: '4000' },
                revision: 0,
                noticeRevision: 0,
            }
        })
        const disk = sql()
        report(2)
        assert.equal(state().overlimitDamageProgress.counts[1], '999')
        assert.equal(state().overlimitDamageProgress.counts[0], '4999')
        assert.deepEqual(sql(), disk, 'non-milestone counts follow existing deferred battle persistence')
        const saved = structuredClone(state().overlimitDamageProgress)
        report(2)
        assert.deepEqual(state().overlimitDamageProgress, saved)
        report(3, { element: false, hurt: { hp_change: 1 } })
        assert.deepEqual(state().overlimitDamageProgress, saved)
        const before = structuredClone(state()),
            beforeSql = sql(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...rest) {
            if (type === notice && value.achievements.some((a) => a.id === 5030030 && a.count[0] >= 1000)) {
                intercepted = true
                throw Error('overlimit-notice-codec')
            }
            return encode.call(this, type, value, ...rest)
        }
        assert.throws(() => report(4, { free: true, twice: true }), /overlimit-notice-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        const packets = report(4, { free: true, twice: true })
        assert.equal(state().overlimitDamageProgress.counts[1], '1001')
        assert.equal(state().overlimitDamageProgress.counts[0], '5001')
        assert.equal(state().overlimitDamageProgress.revision, saved.revision + 1)
        assert.equal(state().overlimitDamageProgress.noticeRevision, 1)
        assert.equal(JSON.parse(sql().state).overlimitDamageProgress.counts[0], '5001')
        assert(packets.some((p) => p.id === 9900))
        for (const id of [5030030, 5030039]) {
            assert(BigInt(state().achievements.entries[id].finishTime) > 0n)
            f.call('AchievementReward', { u32: id })
        }
        const final = structuredClone(state().overlimitDamageProgress)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(state().overlimitDamageProgress, final)
        assert([5030030, 5030039].every((id) => state().achievements.entries[id].claimed))
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
