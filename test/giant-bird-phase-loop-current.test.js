import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ensureStoryCampaignScene } from '../src/story-campaign.js'
import { breakProperty } from '../src/combat-break-properties.js'
import { serverBreakSnapshot } from '../src/combat-break.js'
import { ErrorCode } from '../src/error-codes.js'
const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const encodeProtocol = protocol.encode.bind(protocol)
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
        let storyPackets
        assert.doesNotThrow(() => {
            storyPackets = call('SetStoryId', request)
        }, 'story completion must not invoke the removed11103 encoder')
        protocol.encode = encode
        assert(
            storyPackets.some((p) => p.id === 6060),
            'the native story acknowledgment is retained',
        )
        assert(
            !storyPackets.some((p) => p.id === 11103),
            'story completion must not send the retired phase-stop compatibility notice',
        )
        assert.equal(
            state().combat.skills[boss].skill.skill_id,
            400064407,
            'story completion must not clear actual cast authority',
        )
        assert.deepEqual(state().combat.serverBreaks, beforeStory.combat.serverBreaks)
        assert.deepEqual(state().combat.serverBreakReceipts, beforeStory.combat.serverBreakReceipts)
        assert.deepEqual(state().combat.phaseLoopExits, beforeStory.combat.phaseLoopExits)
        assert(
            !call('SetStoryId', request).some((p) => p.id === 11103),
            'repeated completion must not restore the retired notification',
        )
        const record = state().combat.serverBreaks[boss]
        assert.equal(record.breakMs, 19000)
        assert.equal(record.endMs, 1000)
        assert.deepEqual(sync(game.tick(session.id, session)), [])
        ms += 1000
        assert.equal(
            state().combat.breakCombines?.[boss],
            undefined,
            'full Break no longer opens an inferred ultimate window',
        )
        const beforeTick = state()
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(10797).rsp) throw Error('break-tick-codec-failure')
            return encode(type, value)
        }
        assert.throws(() => game.tick(session.id, session), /break-tick-codec-failure/)
        assert.deepEqual(state(), beforeTick)
        protocol.encode = encode
        assert.equal(sync(game.tick(session.id, session))[0].val.val, Math.trunc(7000 / 19))
        ms += 1000
        const progress = sync(game.tick(session.id, session))[0].val
        assert.equal(progress.weak_state, 1)
        assert.equal(progress.val, Math.trunc((7000 * 2) / 19))
        ms = state().combat.serverBreaks[boss].end_ms
        assert.equal(sync(game.tick(session.id, session))[0].val.weak_state, 2)
        ms = state().combat.serverBreaks[boss].finish_ms
        assert.equal(sync(game.tick(session.id, session))[0].val.weak_state, 0)
        assert(!Object.hasOwn(state(), 'multiCampaign'), 'Break-only ticks must not manufacture an arena dungeon')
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
        protocol.encode = encodeProtocol
        store.close()
    }
})

test('ordinary hurt, partial lock, recovery, pause and current solo dynamic toughness share one Break lifecycle', () => {
    let ms = 1800000000000
    const store = new Store(':memory:'),
        session = {},
        // One native mode2 configuration variant exercises the newly recovered
        // solo branch. The real giant-bird profile remains mode1 in the test above.
        currentTables = new Proxy(tables, {
            get(target, key) {
                if (key === 'find')
                    return (name, id) => {
                        const row = target.find(name, id)
                        return name === 'enemy_pack' && id === 400084 ? { ...row, EnableDynamicToughness: 2 } : row
                    }
                const value = target[key]
                return typeof value === 'function' ? value.bind(target) : value
            },
        }),
        game = new Game(protocol, store, currentTables, {
            clock: () => Math.floor(ms / 1000),
            arenaClockMs: () => ms,
            gmEnabled: true,
        })
    let seq = 1
    const call = (name, value = {}) => {
            const entry = protocol.byName.get('CSProto' + name)
            return game.dispatch(session, {
                id: entry.id,
                seq: seq++,
                payload: entry.req ? protocol.encode(entry.req, value) : Buffer.alloc(0),
            })
        },
        state = () => store.load(session.id).state,
        boss = ((3n << 56n) | 600001n).toString(),
        sync = (packets) =>
            packets
                .filter((p) => p.id === 10797)
                .flatMap((p) => protocol.decode(protocol.byId.get(10797).rsp, p.payload).infos)
    try {
        call('EnterGame', { open_id: 'ordinary-current-break' })
        store.transact(session.id, 0, (s) => {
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
        })
        call('WorldPointAck')
        call('GMCommand', { command: Buffer.from('give 5 500306 1').toString('base64') })
        store.transact(session.id, 0, (s) => {
            const manager = s.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros.find((r) => r.hero_id === group.control).pet_id = s.pets.find(
                (p) => p.config_id === 500306,
            ).guid
        })
        const hero = state().player.heros_info.heros[0].guid,
            add = (cfg, uid) => ({
                base_time: String(ms),
                uint64_dic: [hero, boss, String(uid), String(cfg)],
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
                            verify_info: { source_type: 1, source_id: '1', op_time: '0', battle_index: String(uid) },
                        },
                    },
                ],
            }),
            hurt = {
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
        call('BattleInfoReduce', add(199001011, 201))
        const before = state(),
            ctx = { state: before, tables: currentTables },
            ability = breakProperty(ctx, hero, 230, false),
            pressure = tables.find('template_levelpressure', 1029).break_levelpressure,
            raw = Math.fround(Math.fround(ability * Math.fround(1666 / 10000)) * pressure),
            floor = Math.floor(raw),
            expected = raw - floor < 0.5 ? floor : raw - floor > 0.5 ? floor + 1 : floor % 2 ? floor + 1 : floor
        const first = sync(call('BattleInfoReduce', hurt))[0].val
        assert(expected > 0 && expected < 7000)
        assert.equal(first.val, 7000 - expected)
        assert.equal(first.weak_state, 0)
        assert.equal(sync(call('BattleInfoReduce', hurt)).length, 0, 'retry cannot apply damage or Break twice')
        const hp = state().combat.entities[boss].hp
        assert.equal(hp, before.combat.entities[boss].hp - 1)
        const delay = state().combat.serverBreaks[boss].delayMs
        assert.equal(delay, 60000, '217 uses the current table time ratio')
        ms += delay + 1000
        assert.equal(
            sync(game.tick(session.id, session))[0].val.val,
            7000,
            'idle recovery uses217/218 rather than entering weak state',
        )
        call('BattleInfoReduce', add(310010026, 202)) // Current70% floor.
        const locked = sync(call('BattleInfoReduce', add(400011154, 203)))[0].val
        assert.equal(locked.val, 4900)
        assert.equal(locked.weak_state, 0)
        call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: [boss, '202'],
            battle_info: [{ element_info: { op: 2, tar_id: '1', uniqueId: '2' } }],
        })
        assert.throws(() => call('BreakCombineAttackBegin', { target_uuid: boss, uuid: hero }), {
            code: ErrorCode.InvalidLogic,
        })
        const waitingCast = structuredClone(state().combat.jointStrikes[boss])
        call('SkillStart', { unit_id: hero, skill: { skill_id: 19900101 }, op_time: String(ms) })
        assert.deepEqual(
            state().combat.jointStrikes[boss],
            waitingCast,
            'an unrelated ordinary cast cannot enter the paired JointStrike state',
        )
        const begin = call('TeamCombineAttackBegin', { target_uuid: boss, index: 1, uuid: hero })
        assert.equal(
            protocol.decode(protocol.byId.get(11229).rsp, begin.find((p) => p.id === 11229).payload).success,
            true,
        )
        call('SkillStart', { unit_id: hero, skill: { skill_id: 10101026 }, op_time: String(ms) })
        // Actual current useOneBreak effect, supplied as a numerical fixture;
        // this is not a claim that the starter hero equips this pet effect.
        call('BattleInfoReduce', add(18005110, 206))
        const smallHurt = structuredClone(hurt)
        smallHurt.base_time = String(ms)
        smallHurt.uint64_dic[2] = '206'
        smallHurt.battle_info[0].hurt_info.dmg_inc_id = 3
        smallHurt.battle_info[0].hurt_info.hp_change = 0
        const small = sync(call('BattleInfoReduce', smallHurt)).at(-1).val
        assert.equal(small.weak_state, 3)
        assert.equal(small.use_one_break, true)
        const ended = call('CombineAttackEnd', { attack_id: hero, target_id: boss })
        assert(
            !ended.some((p) => [11242, 11243].includes(p.id)),
            'native combine end never launches an inferred ultimate',
        )
        ms = state().combat.serverBreaks[boss].end_ms
        const timedFinish = game.tick(session.id, session)
        assert.equal(
            sync(timedFinish).at(-1).val.use_one_break,
            undefined,
            'recovery must not replay the one-break impulse',
        )
        assert.equal(sync(timedFinish).at(-1).val.weak_state, 4)
        ms = state().combat.serverBreaks[boss].finish_ms
        assert.deepEqual(
            sync(game.tick(session.id, session)).map((row) => row.val.weak_state),
            [0],
        )
        const broken = sync(call('BattleInfoReduce', add(400072120, 204)))[0].val
        assert.equal(broken.weak_state, 1)
        assert.equal(broken.max_val, 11200)
        assert.equal(broken.weak_break_times, 1)
        const breakEnd = state().combat.serverBreaks[boss].end_ms
        const snapshotContext = {
                state: state(),
                tables: currentTables,
                now: Math.floor(ms / 1000),
                arena_now_ms: ms + 9500,
            },
            snapshot = serverBreakSnapshot(snapshotContext, boss)
        assert.equal(snapshot.val, 5600)
        assert.equal(snapshot.weak_state, 1)
        call('FightBreak', { infos: [{ tarId: boss, val: { val: 999999, weak_state: 0 } }] })
        assert.equal(
            state().combat.breakValues[boss].weak_state,
            1,
            'late client Break report cannot override server authority',
        )
        call('GamePause', { operate: true, game_time: String(ms) })
        ms += 5000
        assert.equal(sync(game.tick(session.id, session)).length, 0)
        assert.equal(state().combat.serverBreaks[boss].end_ms, breakEnd + 5000)
        call('GamePause', { operate: false, game_time: String(ms) })
        ms = state().combat.serverBreaks[boss].finish_ms
        assert.deepEqual(
            sync(game.tick(session.id, session)).map((r) => r.val.weak_state),
            [2, 0],
        )
        assert.equal(state().combat.entities[boss].hp, hp)
        assert.deepEqual(state().tasks, before.tasks)
        call('BattleInfoReduce', add(400072120, 205))
        assert.equal(
            state().combat.breakValues[boss].max_val,
            15400,
            'next full Break uses the next configured Nmax step',
        )
        const ordinaryBegin = call('CombineAttackBegin', { attack_id: hero, target_id: boss })
        assert.equal(
            protocol.decode(protocol.byId.get(11216).rsp, ordinaryBegin.find((p) => p.id === 11216).payload).u32 ?? 0,
            0,
        )
        assert(!ordinaryBegin.some((p) => [11241, 11243].includes(p.id)))
        call('SkillStart', { unit_id: hero, skill: { skill_id: 10101026 }, op_time: String(ms) })
        const combineHurt = structuredClone(hurt)
        combineHurt.base_time = String(ms)
        combineHurt.battle_info[0].hurt_info.dmg_inc_id = 2
        const beforeHurt = state()
        call('BattleInfoReduce', combineHurt)
        assert.equal(state().combat.entities[boss].hp, beforeHurt.combat.entities[boss].hp - 1)
        const combinedHp = state().combat.entities[boss].hp
        call('BattleInfoReduce', combineHurt)
        assert.equal(state().combat.entities[boss].hp, combinedHp, 'combine damage retry remains idempotent')
        const beforeEnd = state(),
            encode = protocol.encode.bind(protocol)
        protocol.encode = (type, value) => {
            if (type === protocol.byId.get(11219).rsp) throw Error('combine-finish-codec-failure')
            return encode(type, value)
        }
        assert.throws(
            () => call('CombineAttackEnd', { attack_id: hero, target_id: boss }),
            /combine-finish-codec-failure/,
        )
        assert.deepEqual(state(), beforeEnd, 'native end failure rolls back admitted lifecycle state')
        protocol.encode = encode
        const end = call('CombineAttackEnd', { attack_id: hero, target_id: boss })
        assert(!end.some((p) => [11242, 11243].includes(p.id)), 'native end does not synthesize LINK_SKILL19999993')
        assert(!call('CombineAttackEnd', { attack_id: hero, target_id: boss }).some((p) => p.id === 11243))
        call('SkillStop', { unit_id: hero, skill_id: '10101026', op_time: String(ms) })
        assert.equal(state().combat.skills[hero], undefined)
        assert.deepEqual(state().tasks, before.tasks)
    } finally {
        protocol.encode = encodeProtocol
        store.close()
    }
})
