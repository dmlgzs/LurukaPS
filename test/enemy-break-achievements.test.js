import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { achievementFixture } from './achievement-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { enemyBreakProperties } from '../src/combat-break.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { enemyBreakRule, enemyBreakValue, recordEnemyBreak } from '../src/enemy-break-progress.js'
import { achievementCatalogue } from '../src/achievements.js'

test('one accepted owned full Break counts once, rolls back on encoding failure, syncs and survives SQLite/relogin', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'enemy-break-achievement-')),
        file = directory + '/runtime.sqlite'
    let f = achievementFixture('parallel361-enemy-break', file)
    const boss = ((3n << 56n) | 600001n).toString(),
        now = 1800000000,
        ms = now * 1000,
        ids = [5030024, 5030025]
    try {
        const { tables } = f
        assert(ids.every((id) => achievementCatalogue(tables).rules.get(id).supported))
        assert(!enemyBreakRule(tables, [13086, 1, 50]))
        f.store.transact(f.session.id, 0, (state) => {
            // Qualified current battle leaf; no story/Boss AI replay or historic kills.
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
        f.store.transact(f.session.id, 0, (state) => {
            const definition = enemyDefinition(tables, state, boss),
                properties = enemyBreakProperties(tables, definition),
                generation = state.combat.enemyActivations[combatEnemyRoot(boss)].generation
            // Trusted near-Break checkpoint using current native properties.
            // The only crossing below zero will be a real accepted damage report.
            state.combat.serverBreaks = {
                [boss]: {
                    ...properties,
                    generation,
                    pack_id: definition.pack_id,
                    count: 0,
                    value: 1,
                    weak_state: 0,
                    attacker: '0',
                    last_damage_ms: ms,
                    last_tick_ms: ms,
                    next_ms: ms + 1000,
                },
            }
        })
        assert.equal(enemyBreakValue(tables, f.state(), [13086, 0, 50]), 0)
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
        const before = f.state(),
            encode = f.protocol.encode,
            achievement = f.protocol.byName.get('CSProtoAchievementSync'),
            sql = f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state
        f.protocol.encode = function (type, value) {
            if (type === achievement.rsp) throw Error('private achievement encode rollback')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', hurt), /private achievement encode rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.equal(f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state, sql)
        const packets = f.call('BattleInfoReduce', hurt),
            breakData = packets
                .filter((packet) => packet.id === 10797)
                .flatMap((packet) => f.protocol.decode(f.protocol.byId.get(10797).rsp, packet.payload).infos),
            achievementPacket = packets.find((packet) => packet.id === achievement.id)
        assert(breakData.some((row) => row.tarId === boss && row.val.weak_state === 1))
        assert(achievementPacket)
        const synced = f.protocol.decode(achievement.rsp, achievementPacket.payload)
        for (const id of ids) {
            assert.equal(f.state().achievements.entries[id].value, 1)
            assert.deepEqual(synced.achievements.find((row) => row.id === id).count, [1])
        }
        assert.equal(f.state().enemyBreakProgress.count, '1')
        assert.equal(f.state().enemyBreakProgress.revision, 1)
        assert.equal(
            JSON.parse(f.store.db.prepare('SELECT state FROM players WHERE account_id=?').get(f.session.id).state)
                .enemyBreakProgress.count,
            '1',
        )
        assert.equal(f.state().combat.entities[boss].hp, before.combat.entities[boss].hp - 1)
        const duplicate = f.call('BattleInfoReduce', hurt)
        assert.equal(f.state().enemyBreakProgress.count, '1')
        assert(!duplicate.some((packet) => packet.id === achievement.id))
        const clone = f.state(),
            accepted = clone.combat.serverBreaks[boss],
            previous = before.combat.serverBreaks[boss],
            cloneBefore = structuredClone(clone)
        assert.equal(recordEnemyBreak(tables, clone, boss, previous, accepted), false)
        assert.deepEqual(clone, cloneBefore)
        const self = structuredClone(before),
            selfNext = { ...accepted, attacker: boss }
        self.combat.serverBreaks[boss] = selfNext
        const selfBefore = structuredClone(self)
        assert.equal(recordEnemyBreak(tables, self, boss, previous, selfNext), false)
        assert.deepEqual(self, selfBefore)
        f.store.close()
        f = achievementFixture('parallel361-enemy-break', file)
        assert.equal(f.state().enemyBreakProgress.count, '1')
        const reconnect = f.entryPackets.find((packet) => packet.id === achievement.id)
        assert(reconnect)
        const afterLogin = f.protocol.decode(achievement.rsp, reconnect.payload)
        for (const id of ids) assert.deepEqual(afterLogin.achievements.find((row) => row.id === id).count, [1])
    } finally {
        f.store.close()
    }
})
