import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { breakActor, breakProperty } from '../src/combat-break-properties.js'
import { breakLevelPressure } from '../src/combat-break.js'

test('current story Break follows the active dungeon suppression switch and attacker efficiency', () => {
    const f = achievementFixture('break-skill-factor-current', ':memory:', { storeOptions: { layoutVersion: 5 } }),
        { tables } = f,
        boss = ((3n << 56n) | 600001n).toString(),
        now = 1800000000,
        ms = now * 1000,
        sync = (packets) =>
            packets
                .filter((packet) => packet.id === 10797)
                .flatMap((packet) => f.protocol.decode(f.protocol.byId.get(10797).rsp, packet.payload).infos)
    try {
        assert.equal(f.store.layoutVersion, 5)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted current battle leaf; this does not replay its story or AI.
            state.tasks = []
            const graph = new TaskGraphs(tables).get(500018),
                task = acceptTask(graph, state, now)
            task.nodes = [makeNode(graph, 2, state)]
            task.nodes[0].client_before = true
            Object.assign(state.world, tables.position(tables.find('world_borthpos', 620701)))
            state.storyCampaign = {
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
            delete state.combat
            ensureStoryCampaignScene(tables, state, now)
        })
        f.call('WorldPointAck')
        const hero = f.state().player.heros_info.heros[0].guid
        assert.equal(tables.get('skillsub_logic').find((row) => row.skillId === 19900101).skillTag, '1')
        f.call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: [hero, boss],
            battle_info: [
                {
                    attr_change: {
                        uuid: hero,
                        attrButeInfos: [{ attrId: 222, attr_values: [{ attr_type: 6, value: 20000 }] }],
                    },
                },
                {
                    attr_change: {
                        uuid: boss,
                        attrButeInfos: [{ attrId: 222, attr_values: [{ attr_type: 6, value: 5000 }] }],
                    },
                },
            ],
        })
        f.call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: [hero, boss, '201', '199001011'],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        buff: {
                            cfg_id: 4,
                            attacker_id: '1',
                            executor_id: '2',
                            source_id: '1',
                            creator_id: '1',
                            begin_time: '0',
                            from_type: 1,
                            from_params: 19900101,
                        },
                        verify_info: { source_type: 1, source_id: '1', op_time: '0', battle_index: '201' },
                    },
                },
            ],
        })
        const before = f.state(),
            c = { state: before, tables },
            ability = breakProperty(c, hero, 230, false),
            pressure = Math.fround(tables.find('template_levelpressure', 1029).break_levelpressure),
            raw = Math.fround(Math.fround(ability * Math.fround(1666 / 10000)) * 2),
            rounded = (amount) => {
                const floor = Math.floor(amount)
                return amount - floor < 0.5 ? floor : amount - floor > 0.5 ? floor + 1 : floor % 2 ? floor + 1 : floor
            },
            expected = rounded(raw),
            reduced = rounded(Math.fround(raw * pressure))
        assert.equal(tables.find('dungeon', before.storyCampaign.dungeon_id).levelSuppressionEnabled, 0)
        assert(reduced > 0 && reduced < expected)
        const attacker = breakActor(c, hero),
            target = breakActor(c, boss)
        assert.equal(target.level - attacker.level, 29)
        const outside = { tables, state: { world: { map_id: 100 }, storyCampaign: before.storyCampaign } }
        assert.equal(breakLevelPressure(outside, attacker, target), pressure)
        assert.equal(breakLevelPressure(outside, attacker, { ...target, camp: 2 }), 1)
        // 60002 official sample: scene 6570 is a trial, while its dungeon is 32410.
        const trial = { tables, state: { world: { map_id: 6570 }, cultTrial: { map_id: 6570, dungeon_id: 32410 } } }
        assert.equal(breakLevelPressure(trial, attacker, target), 1)
        assert.equal(breakProperty(c, hero, 222), 2)
        assert.equal(breakProperty(c, boss, 222), 0.5)
        assert(expected > 0 && expected < 7000)
        const hurt = {
            base_time: String(ms),
            uint64_dic: [hero, boss, '201', '19900101'],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        skill_id: 4,
                        element_uniqueId: '3',
                        hp_change: -1,
                        dmg_inc_id: 1,
                        verify_info: { source_type: 2, source_id: '199001011', op_time: '0', battle_index: '901' },
                    },
                },
            ],
        }
        const changes = (frames) =>
            frames
                .filter((p) => p.id === 10706)
                .flatMap((p) =>
                    f.protocol
                        .decode(f.protocol.byId.get(10706).rsp, p.payload)
                        .battle_info.map((r) => r.hurt_info.change_break_val ?? 0),
                )
        hurt.battle_info[0].hurt_info.change_break_val = -9999
        const first = f.call('BattleInfoReduce', hurt)
        assert.equal(sync(first)[0].val.val, 7000 - expected)
        assert.deepEqual(changes(first), [-expected])
        assert.equal(f.state().combat.entities[boss].hp, before.combat.entities[boss].hp - 1)
        assert.deepEqual(f.state().tasks, before.tasks)
        const retry = f.call('BattleInfoReduce', hurt)
        assert.equal(sync(retry).length, 0)
        assert.deepEqual(changes(retry), [0])
        // Change only the fixture's table view. Keep the actual 29-level gap
        // and check the original level-pressure calculation on a new hit.
        const find = tables.find.bind(tables)
        tables.find = (name, id) => {
            const row = find(name, id)
            return name === 'dungeon' && id === before.storyCampaign.dungeon_id
                ? { ...row, levelSuppressionEnabled: 1 }
                : row
        }
        hurt.battle_info[0].hurt_info.dmg_inc_id++
        hurt.battle_info[0].hurt_info.verify_info.battle_index = '902'
        const second = f.call('BattleInfoReduce', hurt)
        assert.equal(sync(second)[0].val.val, 7000 - expected - reduced)
        assert.deepEqual(changes(second), [-reduced])
        assert.equal(f.state().combat.entities[boss].hp, before.combat.entities[boss].hp - 2)
        const row = (index, delta) => {
            const item = structuredClone(hurt.battle_info[0])
            item.hurt_info.dmg_inc_id = index
            item.hurt_info.hp_change = delta
            item.hurt_info.verify_info.battle_index = String(900 + index)
            return item
        }
        const last = f.call('BattleInfoReduce', {
            ...hurt,
            battle_info: [row(3, -1), row(4, -before.combat.entities[boss].hp)],
        })
        assert.deepEqual(changes(last), [-reduced, -reduced])
        assert.equal(sync(last).length, 1, 'only the nonlethal hit publishes a live bar')
    } finally {
        f.store.close()
    }
})
