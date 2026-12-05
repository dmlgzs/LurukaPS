import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, currentFixedGroup } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { achievementCatalogue } from '../src/achievements.js'
import { parseRewards } from '../src/rewards.js'

test('accepted effective player damage accumulates by report with milestone-only durability and atomic achievement', () => {
    const f = petModelFixture('damage-total-current'),
        encode = f.protocol.encode
    const state = () => f.state(),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    try {
        const model = achievementCatalogue(f.tables),
            id = 5030005,
            target = model.byId.get(id).param
        assert(model.rules.get(id).supported, 'current13088 source must be available')
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = activeFormationManager(state()),
            heroId = manager.groups.find((g) => g.id === manager.cur_group).control
        const pet = f.owned(500001)
        f.call('WearPet', { hero_guid: heroId, pet_guid: pet.guid })
        const enemy = currentFixedGroup(f.tables, state(), { minHp: 100, minSlots: 2 })
        assert.equal(
            state().playerDamageProgress,
            undefined,
            'current assets and enemy metadata cannot create damage history',
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.playerDamageProgress = { version: 1, total: String(target - 6), revision: 0, noticeRevision: 0 }
        })
        const report = (rows) =>
            f.call('BattleInfoReduce', {
                base_time: '1800000000001',
                uint64_dic: [heroId, pet.guid, ...enemy.ids],
                battle_info: rows.map((row) => ({ hurt_info: row })),
            })
        const saved = sql()
        const first = { from_id: '1', tar_id: '3', hp_change: -1, dmg_inc_id: 1, cur_hp: 0, real_damage: 999999999 }
        const packets = report([first])
        assert.equal(state().playerDamageProgress.total, String(target - 5))
        assert.equal(state().combat.entities[enemy.ids[0]].hp, enemy.definitions[0].max_hp - 1)
        assert.deepEqual(sql(), saved, 'ordinary damage stays in the existing deferred combat checkpoint')
        assert.equal(
            packets
                .filter((p) => p.id === 9900)
                .map(decode)
                .flatMap((p) => p.achievements)
                .some((a) => a.id === id),
            false,
        )
        const root = structuredClone(state().playerDamageProgress)
        report([first])
        assert.deepEqual(state().playerDamageProgress, root, 'the hurt receipt excludes a duplicate report')
        report([{ from_id: '3', tar_id: '1', hp_change: -1, dmg_inc_id: 2 }])
        report([{ from_id: '1', tar_id: '3', hp_change: 1, dmg_inc_id: 3 }])
        assert.deepEqual(state().playerDamageProgress, root, 'received damage and healing are not dealt damage')
        report([{ from_id: '2', tar_id: '3', hp_change: -2, dmg_inc_id: 4 }])
        assert.equal(state().playerDamageProgress.total, String(target - 3))
        const batch = [
                { from_id: '1', tar_id: '3', hp_change: -1, dmg_inc_id: 5 },
                { from_id: '2', tar_id: '3', hp_change: -2, dmg_inc_id: 6 },
            ],
            before = structuredClone(state()),
            beforeSql = sql(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === notice && data.achievements.some((a) => a.id === id && a.count[0] === target)) {
                intercepted = true
                throw Error('damage-total-notice-failed')
            }
            return encode.call(this, type, data, ...args)
        }
        assert.throws(() => report(batch), /damage-total-notice-failed/)
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), beforeSql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.protocol.encode = encode
        const completed = report(batch)
        assert.equal(state().playerDamageProgress.total, String(target))
        assert.equal(
            state().playerDamageProgress.revision,
            before.playerDamageProgress.revision + 1,
            'one counter update per accepted report',
        )
        assert.equal(state().playerDamageProgress.noticeRevision, 1)
        assert.equal(
            JSON.parse(sql().state).playerDamageProgress.total,
            String(target),
            'a new milestone is durable immediately',
        )
        const achievement = completed
            .filter((p) => p.id === 9900)
            .map(decode)
            .flatMap((p) => p.achievements)
            .find((a) => a.id === id)
        assert.deepEqual(achievement.count, [target])
        assert(BigInt(achievement.finish_time) > 0n)
        report([{ from_id: '1', tar_id: '4', hp_change: -(enemy.definitions[1].max_hp + 100), dmg_inc_id: 7 }])
        assert.equal(
            state().playerDamageProgress.total,
            String(target + enemy.definitions[1].max_hp),
            'overkill adds only accepted HP loss',
        )
        assert.equal(state().playerDamageProgress.noticeRevision, 1)
        report([{ from_id: '1', tar_id: '4', hp_change: -1, dmg_inc_id: 8 }])
        assert.equal(
            state().playerDamageProgress.total,
            String(target + enemy.definitions[1].max_hp),
            'corpse damage cannot inflate totals',
        )
        const reward = f.call('AchievementReward', { u32: id }).find((p) => p.id === 9902)
        assert.deepEqual(decode(reward).rewards, parseRewards(model.byId.get(id).reward))
        const player = structuredClone(state().player)
        f.call('AchievementReward', { u32: id })
        assert.deepEqual(state().player, player)
        const total = state().playerDamageProgress.total
        f.store.flushPending()
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().playerDamageProgress.total, total)
        assert(state().achievements.entries[id].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
