import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { committedPlayer } from './helpers/committed-player.js'

test('solo 9590 distinguishes boss HP loss from elite damage and restores both totals on login', () => {
    const f = petModelFixture('entrust-boss-damage-current')
    const { tables, game, protocol, store, session } = f
    let now = game.clock()
    game.clock = () => now
    const packet = protocol.byName.get('SCProtoMultiCampaignPlayerDmgInfoSync')
    const damage = (frames) => protocol.decode(packet.rsp, frames.findLast((p) => p.id === packet.id).payload).info[0]
    try {
        const route = getEntrustCatalog(tables).get(10101, 'crisis')
        store.setOnline(session.id, true, session.token)
        const plan = crisisBlueprintPlan(tables, route.scene, route.crisis)
        store.transact(session.id, now, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.player.basic_info.lv = 20
            s.entrust = { records: {}, starRewards: {}, nextInstanceId: 1 }
        })
        f.call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
        f.call('MultiCampaignPlayerLoadFinish')
        const stage = (index, enemyType) => {
            store.transact(session.id, now, (s) => {
                const run = s.entrust.run
                run.stage_index = index
                run.battle_start_time = now
                if (index === plan.story.boss_index)
                    run.materialStory = { phase: 'done', mid_run: true, story_id: plan.story.story_id }
                s.combat.entities = {}
                ensureEntrustSceneObjects(tables, s, now)
            })
            return Object.values(f.state().combat.entities).find(
                (e) =>
                    e.object_id === plan.stages[index - 1].row.id &&
                    tables.find('enemy', e.config_id).enemyType === enemyType,
            )
        }
        const hero = f.state().player.group_mgrs.find((m) => m.type === 1).groups[0].control
        const report = (enemy, loss, id) => ({
            base_time: String(now * 1000 + 1),
            uint64_dic: [hero, enemy.uuid],
            battle_info: [
                { hurt_info: { from_id: '1', tar_id: '2', hp_change: -loss, real_damage: -99999, dmg_inc_id: id } },
            ],
        })
        const elite = stage(2, 2)
        const first = damage(f.call('BattleInfoReduce', report(elite, 3, 1)))
        assert.deepEqual([first.sum_dmg, first.boss_dmg], ['3', '0'])
        now++
        const boss = stage(plan.story.boss_index, 1)
        const hit = report(boss, 7, 2)
        const next = damage(f.call('BattleInfoReduce', hit))
        assert.deepEqual([next.sum_dmg, next.boss_dmg], ['10', '7'])
        f.call('BattleInfoReduce', hit)
        assert.equal(f.state().entrust.run.boss_damage_total, '7')
        const hp = f.state().combat.entities[boss.uuid].hp
        store.setOnline(session.id, false)
        store.flushPending()
        const saved = committedPlayer(store, session.id).persisted.combat
        assert.equal(saved.resumeHits.length, 2)
        assert.equal(saved.entities[boss.uuid].hp, hp)
        const nextSession = {}
        const restored = damage(f.call('EnterGame', { open_id: f.name }, nextSession))
        assert.deepEqual(restored, next)
        store.setOnline(nextSession.id, true, nextSession.token)
        const repeated = f.call('BattleInfoReduce', hit, nextSession)
        const ack = repeated.find((p) => p.id === 10706)
        assert(ack)
        // 10706 acknowledges the current HP bar. Persisted HP includes all remaining bars.
        assert.equal(
            protocol.decode(protocol.byId.get(10706).rsp, ack.payload).battle_info[0].hurt_info.cur_hp,
            boss.hp_phases[0] - 7,
        )
        assert.equal(f.state().combat.entities[boss.uuid].hp, hp)
        assert.equal(f.state().entrust.run.boss_damage_total, '7')
        now++
        const encode = protocol.encode
        try {
            protocol.encode = function (name, ...args) {
                if (name === this.byId.get(10706).rsp) throw Error('damage ack rollback')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => f.call('BattleInfoReduce', report(boss, 7, 2), nextSession), /damage ack rollback/)
        } finally {
            protocol.encode = encode
        }
        assert.equal(f.state().combat.entities[boss.uuid].hp, hp)
        assert.deepEqual(f.state().combat.resumeHits, saved.resumeHits)
        f.call('BattleInfoReduce', report(boss, 7, 2), nextSession)
        assert.equal(f.state().combat.entities[boss.uuid].hp, hp - 7)
        assert.equal(f.state().entrust.run.boss_damage_total, '14')
        // A synthetic burst exceeds the ordinary 32-row diagnostic window.
        // A second login must not reapply even the first row of the last report.
        now++
        const burst = report(boss, 1, 3)
        burst.battle_info = Array.from({ length: 33 }, (_, i) => report(boss, 1, i + 3).battle_info[0])
        const original = f.call('BattleInfoReduce', burst, nextSession)
        damage(original)
        const life = original
            .filter((p) => p.id === 10009)
            .flatMap((p) => protocol.decode(protocol.byId.get(10009).rsp, p.payload).infos)
            .filter((v) => v.uuid === boss.uuid)
        assert.deepEqual(
            life.map((v) => v.hp),
            [boss.hp_phases[0] - 47],
        )
        assert.equal(original.filter((p) => p.id === 10706).length, 1)
        assert(original.findIndex((p) => p.id === 10009) < original.findIndex((p) => p.id === 10706))
        const issued = original
            .filter((p) => p.id === 10706)
            .flatMap((p) => protocol.decode(protocol.byId.get(10706).rsp, p.payload).battle_info)
        assert.equal(issued.length, 33)
        assert(issued.every((h) => h.hurt_info.cur_hp === boss.hp_phases[0] - 47))
        const after = f.state().combat.entities[boss.uuid].hp
        assert.equal(after, hp - 7 - 33)
        assert.equal(f.state().entrust.run.boss_damage_total, '47')
        store.setOnline(nextSession.id, false)
        store.flushPending()
        const fresh = {}
        f.call('EnterGame', { open_id: f.name }, fresh)
        store.setOnline(fresh.id, true, fresh.token)
        const acks = f.call('BattleInfoReduce', burst, fresh).filter((p) => p.id === 10706)
        assert.equal(acks.length, 1)
        assert.equal(f.state().combat.entities[boss.uuid].hp, after)
        assert.equal(f.state().entrust.run.boss_damage_total, '47')
        const hits = acks.flatMap((p) => protocol.decode(protocol.byId.get(10706).rsp, p.payload).battle_info)
        assert.deepEqual(
            hits.map((h) => h.hurt_info.dmg_inc_id),
            burst.battle_info.map((h) => h.hurt_info.dmg_inc_id),
        )
        assert(hits.every((h) => h.hurt_info.cur_hp === boss.hp_phases[0] - 47))
        now++
        f.call('BattleInfoReduce', report(boss, 1, 3), fresh)
        assert.equal(f.state().combat.entities[boss.uuid].hp, after - 1)
        assert(f.state().combat.resumeHits.length <= 32)
    } finally {
        store.close()
    }
})
