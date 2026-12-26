import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'

test('solo 9590 distinguishes boss HP loss from elite damage and restores both totals on login', () => {
    const f = petModelFixture('entrust-boss-damage-current')
    const { tables, game, protocol, store, session } = f
    let now = game.clock()
    game.clock = () => now
    const packet = protocol.byName.get('SCProtoMultiCampaignPlayerDmgInfoSync')
    const damage = (frames) => protocol.decode(packet.rsp, frames.findLast((p) => p.id === packet.id).payload).info[0]
    try {
        const route = getEntrustCatalog(tables).get(10101, 'crisis')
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
        const restored = damage(f.call('EnterGame', { open_id: f.name }, {}))
        assert.deepEqual(restored, next)
    } finally {
        store.close()
    }
})
