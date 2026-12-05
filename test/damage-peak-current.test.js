import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'

test('single damage uses admitted signed pre-floor damage without confusing effective totals or corpse reports', () => {
    const f = petModelFixture('damage-peak-current'),
        encode = f.protocol.encode
    const state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        const model = achievementCatalogue(f.tables)
        assert(
            [5030003, 5030004].every((id) => model.rules.get(id).supported),
            'current13087 source must be available',
        )
        assert.equal(model.rules.get(5030003).conditionProgram.projection, 'boolean')
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            hero = manager.groups.find((g) => g.id === manager.cur_group).control,
            enemy = currentFixedGroup(f.tables, state(), { minHp: 100, minSlots: 3 })
        const hit = (index, source, target, delta, expected) =>
            f.call('BattleInfoReduce', {
                base_time: '1800000000001',
                uint64_dic: [source, target],
                battle_info: [
                    {
                        hurt_info: {
                            from_id: '1',
                            tar_id: '2',
                            hp_change: delta,
                            dmg_inc_id: index,
                            cur_hp: 0,
                            ...(expected === undefined ? {} : { real_damage: expected }),
                        },
                    },
                ],
            })
        hit(1, hero, enemy.ids[0], 0, -999999)
        hit(2, hero, enemy.ids[0], 1, -999999)
        hit(3, enemy.ids[0], hero, -1, -999999)
        assert.equal(
            state().playerDamagePeakProgress,
            undefined,
            'zero loss, healing and received damage do not create an offensive peak',
        )
        hit(4, hero, enemy.ids[0], -1, 999999999)
        assert.equal(state().playerDamagePeakProgress.effectiveMaximum, 1)
        assert.equal(
            state().playerDamagePeakProgress.nativeMaximum,
            0,
            'positive ExpectedHpChange must not be treated as an absolute damage value',
        )
        assert.equal(
            JSON.parse(sql().state).playerDamagePeakProgress,
            undefined,
            'a sub-threshold peak stays in the deferred combat checkpoint',
        )
        hit(5, hero, enemy.ids[0], -1)
        assert.equal(state().playerDamagePeakProgress.effectiveMaximum, 1)
        // Prepare real admitted actors, then a private living1HP checkpoint.
        // No achievement history is inferred from the checkpoint's lost HP.
        hit(6, hero, enemy.ids[1], 0, 0)
        hit(7, hero, enemy.ids[2], 0, 0)
        f.store.transact(f.session.id, 0, (s) => {
            for (const id of enemy.ids.slice(1, 3)) s.combat.entities[id].hp = 1
        })
        const before = structuredClone(state()),
            saved = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(),
            type = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (name, data, ...args) {
            if (name === type && data.achievements.some((a) => a.id === 5030003 && a.count[0] === 1)) {
                intercepted = true
                throw Error('damage-peak-notice-failed')
            }
            return encode.call(this, name, data, ...args)
        }
        assert.throws(() => hit(8, hero, enemy.ids[1], -1, -9999), /damage-peak-notice-failed/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), saved)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        f.protocol.encode = encode
        const packets = hit(8, hero, enemy.ids[1], -1, -9999)
        assert.equal(state().playerDamagePeakProgress.nativeMaximum, 9999)
        assert.equal(state().playerDamagePeakProgress.effectiveMaximum, 1)
        assert.equal(
            BigInt(state().playerDamageProgress.total),
            BigInt(before.playerDamageProgress.total) + 1n,
            '13088 still records only actual HP loss',
        )
        assert.equal(JSON.parse(sql().state).playerDamagePeakProgress.nativeMaximum, 9999)
        const row = packets
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === 5030003)
        assert.deepEqual(row.count, [1])
        assert(BigInt(row.finish_time) > 0n)
        const peak = structuredClone(state().playerDamagePeakProgress)
        hit(8, hero, enemy.ids[1], -1, -9999)
        hit(9, hero, enemy.ids[1], 0, -99999)
        assert.deepEqual(
            state().playerDamagePeakProgress,
            peak,
            'retry and native negative expectations on a corpse cannot raise the peak',
        )
        const larger = hit(10, hero, enemy.ids[2], -1, -99999)
        assert.equal(state().playerDamagePeakProgress.nativeMaximum, 99999)
        assert.equal(state().playerDamagePeakProgress.effectiveMaximum, 1)
        const next = larger
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === 5030004)
        assert.deepEqual(next.count, [1])
        for (const id of [5030003, 5030004]) {
            const reward = f.call('AchievementReward', { u32: id }).find((p) => p.id === 9902)
            assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(id).reward))
        }
        const player = structuredClone(state().player)
        for (const id of [5030003, 5030004]) f.call('AchievementReward', { u32: id })
        assert.deepEqual(state().player, player)
        f.store.flushPending()
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().playerDamagePeakProgress.nativeMaximum, 99999)
        assert(state().achievements.entries[5030003].claimed && state().achievements.entries[5030004].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
