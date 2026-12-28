import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode, acceptTask } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { ErrorCode } from '../src/error-codes.js'
import { activateCombatGroup, recordCombatEnemyDeath } from '../src/combat-enemy-lifecycle.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current completed restartable playable preserves its issued AI hero identity and terminal life state without reopening the run', () => {
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => 1800000000 })
    let seq = 1
    const call = (name, r = {}) => {
            const e = protocol.byName.get(name) ?? protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        decode = (id, frames) => protocol.decode(protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    try {
        call('EnterGame', { open_id: 'completed-playable-ai-current' })
        store.transact(session.id, 0, (s) => {
            // Prepared current task/scene leaf, not an earned full-story replay.
            s.tasks = []
            const graph = new TaskGraphs(tables).get(500013),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 3, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 623201)))
            s.storyCampaign = {
                dungeon_id: 10068,
                group_id: 216,
                difficulty: 1,
                instance_id: 1,
                scenes: [6231, 6232, 6233],
                map_id: 6232,
                completed_scenes: [6231],
                task_ids: tables
                    .get('dungeon_task')
                    .find((r) => r.dungeonId === 10068)
                    .taskIds.split('|')
                    .map(Number),
                status: 2,
                stage_conditions: false,
                stage_index: 0,
                start_time: 1800000000,
                initialized_scene: 6232,
                task_context_loaded_map: 6232,
            }
            delete s.combat
            ensureStoryCampaignScene(tables, s, 1800000000)
        })
        call('WorldPointAck')
        const entryPackets = call('WorldObjEnemyInfo', { obj_id: 2500001, play_id: 62113 }),
            original = decode(
                protocol.byName.get('CSProtoWorldObjEnemyInfo').id,
                entryPackets,
            ).monster_info.monsters.find((r) => r.index === 20).uuid
        call('PlayableStart', { u32: 62113 })
        call('PlayableStep', { playId: 62113, is_step: true, finish_step: 60 })
        call('PlayableFinish', { playId: 62113, index: 0, score: 0 })
        assert.equal(state().playableRuns[62113].status, 3)
        assert.equal(state().playableFinishes[62113].map_id, 6232)
        store.transact(session.id, 0, (s) => {
            // An accepted terminal fact in its separate ledger survives cache
            // eviction. This fixture is not a claim of earning an AI kill.
            activateCombatGroup(s, {
                root: original,
                scopeKey: 'prepared-current-playable-terminal',
                packIds: [10800101],
                active: true,
                activatedAtMs: 1800000000000n,
                adoptExisting: true,
                sourceKind: 'playable',
            })
            const old = s.combat.entities[original]
            old.hp = 0
            old.alive_state = 1
            recordCombatEnemyDeath(s, original, old)
            delete s.combat.entities[original]
        })
        const before = state(),
            packets = call('CSWorldObjAIHeroInfo', { enemy_pack_id: 10800101 }),
            info = decode(9141, packets)
        assert.equal(info.uuid, original)
        assert.equal(info.enemy_pack_id, 10800101)
        assert(packets.findIndex((p) => p.id === 10009) < packets.findIndex((p) => p.id === 9141))
        const life = decode(10009, packets).infos.find((r) => r.uuid === original)
        assert.equal(life.hp, 0)
        assert.equal(life.alive_state, 1)
        assert.equal(state().combat.entities[original].hp, 0)
        assert.deepEqual(state().playableRuns, before.playableRuns)
        assert.deepEqual(state().playableFinishes, before.playableFinishes)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().tasks, before.tasks)
        const unconfigured = tables
            .get('enemy_pack')
            .find(
                (r) =>
                    r.specialCreateType === 1 && tables.find('hero', r.enemyId) && ![10800101, 10800301].includes(r.id),
            )
        const accepted = state()
        assert.throws(() => call('CSWorldObjAIHeroInfo', { enemy_pack_id: unconfigured.id }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), accepted)
        store.transact(session.id, 0, (s) => {
            delete s.playableFinishes[62113]
        })
        const noReceipt = state()
        assert.throws(() => call('CSWorldObjAIHeroInfo', { enemy_pack_id: 10800101 }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), noReceipt)
        store.transact(session.id, 0, (s) => {
            s.playableFinishes = before.playableFinishes
        })
        call('PlayableCancel', { playId: 62113 })
        const cancelled = state()
        assert.throws(() => call('CSWorldObjAIHeroInfo', { enemy_pack_id: 10800101 }), {
            code: ErrorCode.InvalidArgument,
        })
        assert.deepEqual(state(), cancelled)
    } finally {
        store.close()
    }
})
