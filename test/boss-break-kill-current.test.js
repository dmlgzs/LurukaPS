import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { enemyBreakProperties } from '../src/combat-break.js'
import { achievementCatalogue } from '../src/achievements.js'

test('accepted boss death during server full Break counts once, rolls back atomically and survives reward/relogin', () => {
    const f = petModelFixture('boss-break-kill-current'),
        encode = f.protocol.encode,
        boss = ((3n << 56n) | 600001n).toString(),
        now = 1800000000,
        ms = now * 1000
    const state = () => f.state(),
        decode = (packet) => f.protocol.decode(f.protocol.byId.get(packet.id).rsp, packet.payload),
        sql = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        const model = achievementCatalogue(f.tables)
        assert(
            [5030040, 5030041, 5030042].every((id) => model.rules.get(id).supported),
            'BossBreakKill source is available',
        )
        f.store.transact(f.session.id, 0, (s) => {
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
        assert.equal(state().bossBreakKillProgress, undefined, 'old kills or Break counts do not manufacture history')
        const hero = state().player.heros_info.heros[0].guid
        f.store.transact(f.session.id, 0, (s) => {
            const definition = enemyDefinition(f.tables, s, boss),
                properties = enemyBreakProperties(f.tables, definition)
            assert.equal(f.tables.find('enemy', definition.config_id).enemyType, 1)
            s.combat.entities[boss] = { ...definition, uuid: boss, hp: 1, alive_state: 0 }
            s.bossBreakKillProgress = { version: 1, revision: 0, count: '99' }
            s.combat.serverBreaks = {
                [boss]: {
                    ...properties,
                    generation: s.combat.enemyActivations[combatEnemyRoot(boss)].generation,
                    pack_id: definition.pack_id,
                    count: 1,
                    value: properties.max,
                    weak_state: 0,
                    attacker: hero,
                    last_damage_ms: ms,
                    last_tick_ms: ms,
                    next_ms: ms + 1000,
                },
            }
        })
        const checkpoint = structuredClone(state())
        const hit = (index) =>
            f.call('BattleInfoReduce', {
                base_time: String(ms),
                uint64_dic: [hero, boss],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, is_break: true, dmg_inc_id: index } },
                ],
            })
        hit(1)
        assert.equal(state().combat.entities[boss].hp, 0)
        assert.equal(
            state().bossBreakKillProgress.count,
            '99',
            'a client is_break flag cannot replace actual full Break',
        )
        // A private qualified save checkpoint, not a production resurrection or historical kill backfill.
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s, structuredClone(checkpoint))
            const record = s.combat.serverBreaks[boss]
            Object.assign(record, {
                value: 0,
                weak_state: 1,
                start_ms: ms,
                end_ms: ms + record.breakMs,
                finish_ms: ms + record.breakMs + record.endMs,
            })
        })
        const before = structuredClone(state()),
            persisted = sql(),
            sequences = f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all()
        const notice = f.protocol.byName.get('CSProtoAchievementSync').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === notice && value.achievements.some((a) => a.id === 5030040 && a.count[0] === 100)) {
                intercepted = true
                throw Error('boss-break-kill-notice-failed')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => hit(2), /boss-break-kill-notice-failed/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(sql(), persisted)
        assert.deepEqual(f.store.db.prepare('SELECT * FROM sequences ORDER BY name').all(), sequences)
        const packets = hit(2)
        assert.equal(state().bossBreakKillProgress.count, '100')
        assert.equal(JSON.parse(sql().state).bossBreakKillProgress.count, '100')
        const synced = packets
            .filter((p) => p.id === 9900)
            .flatMap((p) => decode(p).achievements)
            .find((a) => a.id === 5030040)
        assert.deepEqual(synced.count, [100])
        assert(BigInt(synced.finish_time) > 0n)
        hit(3)
        assert.equal(state().bossBreakKillProgress.count, '100', 'later corpse damage cannot repeat the death edge')
        f.call('AchievementReward', { u32: 5030040 })
        assert(state().achievements.entries[5030040].claimed)
        const player = structuredClone(state().player)
        f.call('AchievementReward', { u32: 5030040 })
        assert.deepEqual(state().player, player)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(state().bossBreakKillProgress.count, '100')
        assert(state().achievements.entries[5030040].claimed)
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
