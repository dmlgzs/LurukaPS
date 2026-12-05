import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'

test('admitted perfect-defense frames count independently of pair/time and deduplicate recent transport replays', () => {
    const f = petModelFixture('parry-progress-current'),
        encode = f.protocol.encode
    let session = f.session
    const call = (name, r = {}) => f.call(name, r, session),
        state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        const model = achievementCatalogue(f.tables)
        assert(
            [5030009, 5030010, 5030011].every((id) => model.rules.get(id).supported),
            'current15051 source must be available',
        )
        f.store.transact(session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            enemy = currentFixedGroup(f.tables, state(), { minHp: 100 }).ids[0],
            entry = f.protocol.byName.get('CSProtoPerfectDefense'),
            request = { uuid: hero, target_uuid: enemy }
        const report = (seq, r = request) =>
            f.game.dispatch(session, { id: entry.id, seq, payload: f.protocol.encode(entry.req, r) })
        f.store.transact(session.id, 0, (s) => {
            s.combat.perfectDefenses = {
                [hero + ':' + enemy]: { defender: hero, target: enemy, time: 1, diagnostic_count: 10000 },
            }
        })
        assert.equal(state().parryProgress, undefined, 'bounded pair telemetry cannot manufacture lifetime successes')
        f.store.transact(session.id, 0, (s) => {
            s.parryProgress = { version: 1, count: '99', revision: 0, milestoneRevision: 0, recent: [] }
        })
        report(10760, { uuid: enemy, target_uuid: enemy })
        assert.equal(state().parryProgress.count, '99', 'a configured enemy is not an owned defender')
        report(0)
        assert.equal(
            state().parryProgress.count,
            '99',
            'an unsequenced report does not establish a unique native event',
        )
        const before = structuredClone(state()),
            saved = sql(),
            pending = f.store.pending.get(session.id),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (name, data, ...args) {
            if (name === type && data.achievements.some((a) => a.id === 5030009 && a.count[0] === 100)) {
                intercepted = true
                throw Error('parry-progress-notice-failed')
            }
            return encode.call(this, name, data, ...args)
        }
        assert.throws(() => report(10765), /parry-progress-notice-failed/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.strictEqual(f.store.pending.get(session.id), pending)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        f.protocol.encode = encode
        const packets = report(10765)
        assert.equal(state().parryProgress.count, '100')
        assert.equal(state().parryProgress.last.defender, hero)
        assert.equal(state().parryProgress.last.target, enemy)
        assert.equal(
            JSON.parse(sql().state).parryProgress.count,
            '100',
            'a newly reached table threshold is durable immediately',
        )
        const achievement = packets
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === 5030009)
        assert.deepEqual(achievement.count, [100])
        assert(BigInt(achievement.finish_time) > 0n)
        assert.equal(
            packets.some((p) => p.id === entry.id),
            false,
            'PerfectDefense remains a no-reply report',
        )
        report(10765)
        assert.equal(state().parryProgress.count, '100', 'the same recent scoped frame is not another success')
        report(10766)
        assert.equal(state().parryProgress.count, '101', 'a different frame at the same time and pair is a new success')
        assert.equal(
            JSON.parse(sql().state).parryProgress.count,
            '100',
            'ordinary successes use the deferred combat checkpoint',
        )
        const reward = call('AchievementReward', { u32: 5030009 }).find((p) => p.id === 9902)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(5030009).reward))
        const player = structuredClone(state().player)
        call('AchievementReward', { u32: 5030009 })
        assert.deepEqual(state().player, player)
        session = {}
        call('EnterGame', { open_id: f.name })
        call('MapLoadFinish')
        assert.equal(state().parryProgress.count, '101')
        assert(state().achievements.entries[5030009].claimed)
        report(10765)
        assert.equal(
            state().parryProgress.count,
            '102',
            'a new connection can legitimately restart transport sequence numbering',
        )
        const currentDefinition = enemyDefinition(f.tables, state(), enemy)
        // Complete this real target's configured bars. Overkill must not
        // bypass the next bar just to manufacture a dead-target fixture.
        for (let i = 0; i < (currentDefinition.hp_phases?.length ?? 1); i++) {
            const view = enemyHpView(currentDefinition, state().combat.entities[enemy]?.hp ?? currentDefinition.max_hp)
            call('BattleInfoReduce', {
                base_time: String(1800000000001 + i),
                uint64_dic: [hero, enemy],
                battle_info: [
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            hp_change: -view.hp,
                            cur_phase: view.phase,
                            dmg_inc_id: i + 1,
                        },
                    },
                ],
            })
        }
        assert.equal(state().combat.entities[enemy].hp, 0)
        report(10767)
        assert.equal(
            state().parryProgress.count,
            '103',
            'a queued successful report may arrive after the hostile target dies',
        )
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
