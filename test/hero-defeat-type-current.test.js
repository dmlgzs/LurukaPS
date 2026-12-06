import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { achievementCatalogue } from '../src/achievements.js'
import { heroDefeatValue } from '../src/hero-defeat-progress.js'

test('typed hero defeat projects accepted exact-enemy history and completes a current boss fatality atomically', () => {
    const f = petModelFixture('hero-defeat-type-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
        boss = ((3n << 56n) | 600001n).toString(),
        now = 1800000000
    let victim, control
    f.game.clock = () => now
    try {
        assert(achievementCatalogue(f.tables).rules.get(5030029).supported, '13070 must join the shared defeat source')
        f.store.transact(f.session.id, now, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s, { heroes: [107002] })
            control = s.player.group_mgrs.find((m) => m.type === 1).groups[0].control
            victim = s.player.heros_info.heros.find((h) => h.conf_id === 107002 && h.guid !== control).guid
        })
        f.call('QuickChangeGroupInfo', {
            type: 1,
            id: 1,
            infos: [control, victim].map((hero_guid) => ({ hero_guid, pet_guid: '0' })),
        })
        f.store.transact(f.session.id, now, (s) => {
            s.tasks = []
            const graph = new TaskGraphs(f.tables).get(500018),
                task = acceptTask(graph, s, now)
            task.nodes = [makeNode(graph, 2, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 620701)))
            s.storyCampaign = {
                dungeon_id: 10071,
                group_id: 219,
                difficulty: 1,
                instance_id: 1,
                scenes: [6207],
                map_id: 6207,
                completed_scenes: [],
                task_ids: [500018],
                status: 2,
                stage_conditions: false,
                stage_index: 0,
                start_time: now,
                initialized_scene: 6207,
                task_context_loaded_map: 6207,
            }
            delete s.combat
            ensureStoryCampaignScene(f.tables, s, now)
        })
        f.call('WorldPointAck')
        const definition = enemyDefinition(f.tables, state(), boss)
        assert.equal(f.tables.find('enemy', definition.config_id).enemyType, 1)
        const sample = structuredClone(state())
        sample.heroDefeatProgress = { version: 1, revision: 99, counts: { 300071: 99, 310846: 2 } }
        assert.equal(f.tables.find('enemy', 300071).enemyType, 3)
        assert.equal(
            heroDefeatValue(f.tables, sample, [13070, 1, 1]),
            0,
            'ordinary and unavailable enemies are not classified as bosses',
        )
        assert.equal(heroDefeatValue(f.tables, state(), [13070, 1, 1]), 0)
        assert.equal(state().heroDefeatProgress, undefined, 'predicate reads do not invent history')
        const request = (index, delta) => ({
            base_time: String(now * 1000 + index),
            uint64_dic: [boss, victim],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: delta, cur_hp: 0, dmg_inc_id: index } }],
        })
        const hp = () => state().player.heros_info.battle_infos.find((h) => h.hero_id === victim).hp
        f.call('BattleInfoReduce', request(1, 0))
        assert(hp() > 0)
        assert.equal(state().heroDefeatProgress, undefined)
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id),
            notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === 5030029 && a.count[0] === 1)) {
                intercepted = true
                throw Error('boss-defeat-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('BattleInfoReduce', request(2, -1000000)), /boss-defeat-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.call('BattleInfoReduce', request(2, -1000000))
        assert.equal(hp(), 0)
        assert.equal(state().heroDefeatProgress.counts[definition.config_id], 1)
        assert.equal(heroDefeatValue(f.tables, state(), [13070, 1, 1]), 1)
        assert.equal(state().achievements.entries[5030029].value, 1)
        assert(BigInt(state().achievements.entries[5030029].finishTime) > 0n)
        assert.equal(JSON.parse(disk().state).heroDefeatProgress.counts[definition.config_id], 1)
        const facts = structuredClone(state().heroDefeatProgress)
        f.call('ReviveHero', { hero_uuid: victim, revive_val: 100 })
        f.call('BattleInfoReduce', request(2, -1000000))
        assert(hp() > 0)
        assert.deepEqual(state().heroDefeatProgress, facts)
        f.call('AchievementReward', { u32: 5030029 })
        f.call('EnterGame', { open_id: f.name }, {})
        assert(state().achievements.entries[5030029].claimed)
        assert.deepEqual(state().heroDefeatProgress, facts)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
