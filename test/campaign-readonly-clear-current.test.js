import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { campaignStagePlan } from '../src/campaign-stage-plan.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { readDraftField } from '../src/dirty-rows.js'
import { committedPlayer } from './helpers/committed-player.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { reconcileTechnologyPoints } from '../src/technology-points.js'
import { syncLinkPower } from '../src/currency.js'

test('10705 final6215 clear owns a published clear ledger and rolls it back with failed settlement encoding', () => {
    const f = petModelFixture('campaign-readonly-final-clear')
    try {
        f.call('GMCommand', modelCommand('give', [1, 107003, 1]))
        const attacker = f.state().player.heros_info.heros.find((hero) => hero.conf_id === 107003).guid
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
            state.player.basic_info.lv = 30
            // Keep the trusted level checkpoint's derived balances coherent.
            reconcileTechnologyPoints(f.tables, state)
            syncLinkPower(f.tables, state)
            state.storyCampaignClears = { 10010: { count: 1, time: 1 } }
            const manager = state.player.group_mgrs.find((row) => row.type === 1),
                group = manager.groups.find((row) => row.id === manager.cur_group)
            group.heros = [{ hero_id: attacker, pet_id: '0' }]
            group.control = attacker
            state.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            state.tasks = [
                {
                    task_id: 202025,
                    nodes: [{ ...makeNode(new TaskGraphs(f.tables).get(202025), 4, state), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    start_time: 1,
                },
            ]
        })
        f.call('CampaignCreate', { group_id: 204, difficulty: 1 })
        assert.equal(f.state().storyCampaign.dungeon_id, 10023)
        const plan = campaignStagePlan(f.tables, 6215),
            last = plan.at(-1)[0],
            target = ((3n << 56n) | BigInt(last.id)).toString()
        assert.equal(last.id, 1500020)
        f.store.transact(f.session.id, 0, (state) => {
            // Trusted last-wave checkpoint; no full chapter replay.
            state.storyCampaign.stage_index = plan.length - 1
            ensureStoryCampaignScene(f.tables, state, 1800000000)
            for (const row of plan.slice(0, -1).flat()) {
                if (f.tables.find('world_spawner', row.spawnerId)?.objectType !== 50) continue
                const packs = String(f.tables.find('world_enemy_group', row.expandId).enemyList).split('|')
                for (const [slot, pack] of packs.entries()) {
                    const uuid = ((3n << 56n) | (BigInt(slot) << 32n) | BigInt(row.id)).toString(),
                        definition = enemyDefinition(f.tables, state, uuid)
                    state.combat.entities[uuid] = {
                        ...definition,
                        uuid,
                        pack_id: Number(pack),
                        hp: 0,
                        delta: -definition.max_hp,
                        sp: 0,
                        alive_state: 1,
                        updated_at: 1800000000,
                    }
                }
            }
            ensureStoryCampaignScene(f.tables, state, 1800000000)
        })
        f.call('TryCreateWorldObj', { objs: [target] })
        f.store.flushPending()
        f.call('BattleInfoReduce', {
            base_time: '1800000000001',
            uint64_dic: [attacker, target],
            battle_info: [
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        hp_change: -(enemyDefinition(f.tables, f.state(), target).max_hp - 307),
                        dmg_inc_id: 1,
                    },
                },
            ],
        })
        const wounded = f.state().combat.entities[target]
        assert.equal(wounded.hp ?? enemyDefinition(f.tables, f.state(), target).max_hp + (wounded.delta ?? 0), 307)
        const protocol = f.protocol.byName.get('CSProtoBattleInfoReduce'),
            handler = f.game.handlers.get(protocol.id),
            before = structuredClone(f.state()),
            disk = committedPlayer(f.store, f.session.id),
            encode = f.protocol.encode,
            hit = {
                base_time: '1800000000002',
                uint64_dic: [attacker, target],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -307, dmg_inc_id: 2 } }],
            }
        let borrowed
        f.game.handlers.set(protocol.id, (context, request) => {
            borrowed = readDraftField(context.state, 'storyCampaignClears')
            // Disk-loaded v5 headers are sealed; an in-memory fixture may
            // still retain its newly created mutable header in the cache.
            Object.freeze(borrowed[10010])
            Object.freeze(borrowed)
            context.state.storyCampaignClears = borrowed
            assert(Object.isFrozen(borrowed), 'model the published header retained by forkV5Report')
            return handler(context, request)
        })
        f.protocol.encode = function (schema, ...args) {
            if (schema === f.protocol.byName.get('CSProtoCampaignInfoSync').rsp)
                throw Error('campaign-final-clear-encode')
            return encode.call(this, schema, ...args)
        }
        try {
            assert.throws(() => f.call('BattleInfoReduce', hit), /campaign-final-clear-encode/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(committedPlayer(f.store, f.session.id), disk)
        assert.equal(borrowed[10023], undefined)
        const oldClear = borrowed[10010]
        f.call('BattleInfoReduce', hit)
        const after = f.state(),
            clear = after.storyCampaignClears[10023],
            exp = after.player.basic_info.exp
        assert.equal(clear.count, 1)
        assert.equal(clear.time, 1800000000)
        assert.deepEqual(after.storyCampaignClears[10010], oldClear)
        assert.equal(borrowed[10023], undefined, 'successful settlement must also leave its old snapshot untouched')
        f.game.handlers.set(protocol.id, handler)
        f.call('BattleInfoReduce', hit)
        assert.deepEqual(f.state().storyCampaignClears[10023], clear)
        assert.equal(f.state().player.basic_info.exp, exp)
        f.store.flushPending()
        assert.deepEqual(committedPlayer(f.store, f.session.id).persisted.storyCampaignClears[10023], clear)
    } finally {
        f.store.close()
    }
})
