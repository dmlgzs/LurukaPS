import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
test('current self-break effect interrupts via native break sync, recovers on server time, and preserves HP/tasks atomically', () => {
    let ms = 1800000000000
    const store = new Store(':memory:'),
        session = {},
        game = new Game(protocol, store, tables, { clock: () => Math.floor(ms / 1000), arenaClockMs: () => ms })
    let seq = 1
    const call = (name, r = {}) => {
            const e = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: e.id,
                seq: seq++,
                payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        boss = ((3n << 56n) | 600001n).toString(),
        request = { story_id: 101265, story_type: 2, is_skip: true, tag: 0 },
        effect = (unique, { cfg = 400064441, source = 1891707679, time = ms } = {}) => ({
            base_time: String(time),
            uint64_dic: [boss, String(unique), String(cfg)],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '1',
                        uniqueId: '2',
                        buff: {
                            cfg_id: 3,
                            attacker_id: '1',
                            executor_id: '1',
                            creator_id: '1',
                            source_id: '1',
                            begin_time: '0',
                            from_type: 1,
                            from_params: 400064407,
                        },
                        verify_info: { source_type: 1, source_id: String(source), op_time: '0' },
                    },
                },
            ],
        }),
        sync = (packets) =>
            packets
                .filter((p) => p.id === 10797)
                .flatMap((p) => protocol.decode(protocol.byId.get(10797).rsp, p.payload).infos)
    try {
        call('EnterGame', { open_id: 'giant-bird-phase-loop' })
        store.transact(session.id, 0, (s) => {
            // Prepared current battle leaf, not full-story or AI-engine replay.
            s.tasks = []
            const graph = new TaskGraphs(tables).get(500018),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 2, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 620701)))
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
                start_time: 1800000000,
                initialized_scene: 6207,
                task_context_loaded_map: 6207,
            }
            delete s.combat
            ensureStoryCampaignScene(tables, s, 1800000000)
            s.combat.entities[boss].hp = 28
        })
        call('WorldPointAck')
        call('SkillStart', {
            unit_id: boss,
            skill: { skill_id: 400064407, begin_time: '1800000000000' },
            op_time: '1800000000000',
        })
        assert.equal(state().combat.skills[boss].skill.skill_id, 400064407)
        ms += 4300
        assert.equal(
            sync(call('BattleInfoReduce', effect(100, { source: 1 }))).length,
            0,
            'unrelated behavior cannot execute this effect',
        )
        call('BattleInfoReduce', effect(101, { cfg: 400064010 }))
        assert.equal(sync(call('BattleInfoReduce', effect(102))).length, 0, 'active immunity blocks an unforced drain')
        call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: [boss, '101'],
            battle_info: [{ element_info: { op: 2, tar_id: '1', uniqueId: '2' } }],
        })
        const before = state(),
            encode = protocol.encode.bind(protocol)
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(10797).rsp) throw Error('break-codec-failure')
            return encode(type, value)
        }
        assert.throws(() => call('BattleInfoReduce', effect(103)), /break-codec-failure/)
        assert.deepEqual(state(), before)
        protocol.encode = encode
        const addAndFree = effect(103)
        addAndFree.battle_info.push({ element_info: { op: 2, tar_id: '1', uniqueId: '2' } })
        const packets = call('BattleInfoReduce', addAndFree),
            first = sync(packets)[0]
        assert.deepEqual(first, {
            tarId: boss,
            attackerId: boss,
            val: { val: 0, max_val: 7000, weak_state: 1, chg_time_p: String(ms) },
        })
        assert(!packets.some((p) => p.id === 11103), 'remote-only skill-stop is not a local break mechanism')
        assert.equal(state().combat.skills[boss].skill.skill_id, 400064407, 'await the actual client stop callback')
        assert.equal(state().combat.entities[boss].hp, 28)
        assert.equal(state().combat.entities[boss].alive_state, 0)
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().storyKillReceipts, before.storyKillReceipts)
        assert.equal(Object.keys(state().combat.serverBreakReceipts).length, 1)
        assert.equal(state().combat.elements['103'], undefined, 'native one-shot effect frees within its add batch')
        assert.equal(sync(call('BattleInfoReduce', effect(103))).length, 0)
        assert.equal(
            sync(call('BattleInfoReduce', effect(104))).length,
            0,
            'same cast cannot execute the same behavior twice',
        )
        const beforeStory = state()
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(11103).rsp) throw Error('compat-stop-codec-failure')
            return encode(type, value)
        }
        assert.throws(() => call('SetStoryId', request), /compat-stop-codec-failure/)
        assert.deepEqual(state(), beforeStory)
        protocol.encode = encode
        const storyPackets = call('SetStoryId', request),
            stop = storyPackets.find((p) => p.id === 11103)
        assert(stop, 'retain the scoped compatibility notice until Break is complete and verified')
        assert.equal(protocol.decode(protocol.byId.get(11103).rsp, stop.payload).unit_id, boss)
        assert.equal(protocol.decode(protocol.byId.get(11103).rsp, stop.payload).skill_id, 400064407)
        assert(storyPackets.findIndex((p) => p.id === 6060) < storyPackets.findIndex((p) => p.id === 11103))
        assert.equal(
            state().combat.skills[boss].skill.skill_id,
            400064407,
            'compatibility must not clear actual cast authority',
        )
        assert.deepEqual(state().combat.serverBreaks, beforeStory.combat.serverBreaks)
        assert.deepEqual(state().combat.serverBreakReceipts, beforeStory.combat.serverBreakReceipts)
        assert(
            !call('SetStoryId', request).some((p) => p.id === 11103),
            'do not resend compatibility on repeated completion',
        )
        const record = state().combat.serverBreaks[boss]
        assert.equal(record.breakMs, 19000)
        assert.equal(record.endMs, 1000)
        assert.deepEqual(sync(game.tick(session.id, session)), [])
        ms += 1000
        const beforeTick = state()
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(10797).rsp) throw Error('break-tick-codec-failure')
            return encode(type, value)
        }
        assert.throws(() => game.tick(session.id, session), /break-tick-codec-failure/)
        assert.deepEqual(state(), beforeTick)
        protocol.encode = encode
        const progress = sync(game.tick(session.id, session))[0].val
        assert.equal(progress.weak_state, 1)
        assert.equal(progress.val, Math.trunc(7000 / 19))
        ms = record.end_ms
        assert.equal(sync(game.tick(session.id, session))[0].val.weak_state, 2)
        ms = record.finish_ms
        assert.equal(sync(game.tick(session.id, session))[0].val.weak_state, 0)
        assert.equal(state().combat.serverBreaks[boss], undefined)
        assert.equal(state().combat.entities[boss].hp, 28)
        assert.equal(sync(call('BattleInfoReduce', effect(105))).length, 0, 'completed cast receipt survives recovery')
        call('SkillStart', { unit_id: boss, skill: { skill_id: 400064211 }, op_time: '1800000000001' })
        assert.equal(
            sync(call('BattleInfoReduce', effect(106))).length,
            0,
            'a later phase skill does not admit this effect',
        )
        assert.equal(state().combat.skills[boss].skill.skill_id, 400064211)
        assert(
            !call('SetStoryId', request).some((p) => p.id === 11103),
            'compatibility must not target a later phase skill',
        )
        call('SkillStart', { unit_id: boss, skill: { skill_id: 400064407 }, op_time: String(ms) })
        assert.equal(
            sync(call('BattleInfoReduce', effect(107, { time: ms - 1000 }))).length,
            0,
            'old effect cannot belong to a new cast',
        )
        assert.equal(sync(call('BattleInfoReduce', effect(108))).length, 1)
        store.transact(session.id, 0, (s) => {
            s.combat.enemyActivations[boss].generation++
        })
        ms += 1000
        assert.equal(
            sync(game.tick(session.id, session)).length,
            0,
            'retired generation must not interrupt the replacement wave',
        )
        assert.equal(state().combat.serverBreaks[boss], undefined)
    } finally {
        store.close()
    }
})
