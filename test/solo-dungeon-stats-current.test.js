import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { getEntrustCatalog, ensureEntrustSceneObjects } from '../src/entrust.js'
import { crisisBlueprintPlan } from '../src/crisis-blueprint-stages.js'
import { grantRewards } from '../src/rewards.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { ErrorCode } from '../src/error-codes.js'
import { soloStatsRecorder } from '../src/solo-dungeon-stats.js'

test('9608 follows live nested summon ownership, separates non-boss healing and preserves uint64 damage', () => {
    const owner = '123',
        h = '456',
        run = {
            kind: 'crisis',
            map_id: 639,
            status: 2,
            stage_index: 1,
            battle_start_time: 1,
            materialStory: { phase: 'done', boss_index: 2, boss_id: 1500005 },
            detailed_stats: [{ hero_info: { guid: h }, kibo_info: { guid: owner, dmg: '9007199254740993' } }],
        }
    const combat = { map_id: 639, summonSession: 'test', summons: {}, summonRequests: {} }
    for (const [id, parent] of [
        ['88', '89'],
        ['89', owner],
    ]) {
        const info = { unit_id: id, config_id: 123, summon_type: 1 }
        const link = { ...info, owner_id: parent }
        combat.summons[id] = { ...link, info, request_key: id, battle_index: id }
        combat.summonRequests[id] = link
    }
    const c = { state: { world: { map_id: 639 }, combat, entrust: { run } }, combatSessionId: 'test' }
    const writer = soloStatsRecorder(c, run)
    writer.damage('88', 4, false)
    writer.friendly(h, '88', 3, null)
    combat.summonRequests['89'].removed = true
    writer.damage('88', 50, false)
    assert.deepEqual(run.detailed_stats[0].kibo_info, { guid: owner, dmg: '9007199254740997', heal: '3' })
})

test('9608 solo crisis separates hero and pet totals, preserves settlement and never charges on query', () => {
    const f = petModelFixture('current-solo-dungeon-stats')
    let now = 1800000000
    f.game.clock = () => now
    f.game.arenaClockMs = () => now * 1000
    let session = f.session
    const call = (name, data = {}) => f.call(name, data, session)
    const query = () => {
        const frames = call('MultiCampaignDetailedStats')
        assert.deepEqual(
            frames.map((row) => row.id),
            [9608],
        )
        return f.protocol.decode('SCPlayerDetailedStatsSync', frames[0].payload)
    }
    try {
        assert.throws(query, { code: ErrorCode.NotInMultiCampaign })
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 60
            grantRewards(f.tables, s, [{ itemtype: 10, itemid: 411, itemnum: 1 }])
        })
        const pet = f.owned(500001)
        const mgr = activeFormationManager(f.state()),
            hero = mgr.groups.find((g) => g.id === mgr.cur_group).control
        call('WearPet', { hero_guid: hero, pet_guid: pet.guid })
        const route = getEntrustCatalog(f.tables).get(10301, 'crisis')
        const plan = crisisBlueprintPlan(f.tables, route.scene, route.crisis)
        call('MultiCampaignCreate', { dungeon_id: route.crisis.dungeonId, scene_type: 12 })
        call('MultiCampaignPlayerLoadFinish')
        assert.equal(f.state().world.map_id, 639)
        assert.equal(query().info[0].heros[0].hero_info.guid, hero)
        // Retain the admitted scene. Only qualify the final combat stage.
        f.store.transact(f.session.id, now, (s) => {
            const run = s.entrust.run
            run.stage_index = plan.story.boss_index
            run.battle_start_time = now - 10
            run.materialStory = {
                phase: 'done',
                mid_run: true,
                story_id: plan.story.story_id,
                boss_id: plan.story.boss_id,
                boss_index: plan.story.boss_index,
                instance_id: run.instance_id,
                map_id: run.map_id,
            }
            s.combat.entities = {}
            ensureEntrustSceneObjects(f.tables, s, now)
        })
        const boss = Object.values(f.state().combat.entities).find((row) => row.object_id === plan.story.boss_id)
        assert(boss.hp > 100)
        const hit = (a, b, delta, index) => ({
            hurt_info: { from_id: String(a), tar_id: String(b), hp_change: delta, dmg_inc_id: index },
        })
        const battle = (...rows) => ({
            base_time: String(++now * 1000),
            uint64_dic: [hero, pet.guid, boss.uuid],
            battle_info: rows,
        })
        const first = battle(hit(3, 1, -9, 1), hit(3, 2, -7, 2), hit(1, 2, 20, 3), hit(2, 3, -13, 4))
        const reduce = (r) => call('BattleInfoReduce', r)
        const before = query(),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (name, ...args) {
                if (name === f.protocol.byId.get(10706).rsp) throw Error('stats-rollback')
                return encode.call(this, name, ...args)
            }
            assert.throws(() => reduce(first), /stats-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(query(), before)
        reduce(first)
        const partial = query()
        reduce(first)
        assert.deepEqual(query(), partial)
        const pair = partial.info[0].heros.find((r) => r.hero_info.guid === hero)
        assert.equal(pair.kibo_info.guid, pet.guid)
        assert.equal(pair.kibo_info.config_id, 500001)
        assert.deepEqual(
            [pair.hero_info.take_dmg, pair.hero_info.boss_take_dmg, pair.hero_info.heal, pair.hero_info.boss_heal],
            ['9', '9', '7', '7'],
        )
        assert.deepEqual(
            [pair.kibo_info.dmg, pair.kibo_info.boss_dmg, pair.kibo_info.take_dmg, pair.kibo_info.boss_take_dmg],
            ['13', '13', '7', '7'],
        )
        const final = battle(...(boss.hp_phases ?? [boss.hp]).map((n, i) => hit(1, 3, -n - 100, i + 10)))
        reduce(final)
        assert(f.state().entrust.run.battle_complete)
        call('StaminaBoxGet', { box_id: route.chest.id, times: 1 })
        const changes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
        const sql = changes(),
            result = query()
        assert.equal(result.info.length, 1)
        assert.equal(result.info[0].player_id, f.session.id)
        assert.equal(result.info[0].player_level, '60')
        assert.equal(result.mvp_player_id ?? 0, 0)
        assert.equal(result.info[0].heros[0].hero_info.dmg, String(boss.hp - 13))
        assert.equal(result.info[0].heros[0].hero_info.boss_dmg, String(boss.hp - 13))
        assert.equal(f.state().entrust.run.damage_total, String(boss.hp))
        assert.deepEqual(query(), result)
        assert.equal(changes(), sql)
        session = {}
        call('EnterGame', { open_id: f.name, reconnect: true })
        assert.deepEqual(query(), result)
        call('MultiCampaignQuit')
        assert.throws(query, { code: ErrorCode.NotInMultiCampaign })
    } finally {
        f.store.close()
    }
})
