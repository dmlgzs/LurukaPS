import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { enemyDefinition } from '../src/enemy-state.js'
import { combatEnemyRoot } from '../src/combat-enemy-lifecycle.js'
import { observeJointStrikePoints, consumeJointStrikeHit } from '../src/combat-joint-strike.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { permanentFixture } from './growup-permanent-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration()

function ordinaryFixture() {
    const tables = new Tables(cfg.tables),
        protocol = new Protocol(cfg.base),
        store = new Store(':memory:'),
        session = {}
    let ms = 1796412449937,
        seq = 1
    const game = new Game(protocol, store, tables, {
        clock: () => Math.floor(ms / 1000),
        arenaClockMs: () => ms,
        gmEnabled: true,
    })
    const frame = (name, request = {}) => {
        const entry = protocol.byName.get('CSProto' + name)
        return { id: entry.id, seq: seq++, payload: entry.req ? protocol.encode(entry.req, request) : Buffer.alloc(0) }
    }
    const dispatch = (request) => game.dispatch(session, request),
        call = (name, data) => dispatch(frame(name, data)),
        state = () => store.load(session.id).state,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        target = ((4n << 56n) | 106021049n).toString()
    call('EnterGame', { open_id: 'native-joint-strike-current' })
    for (const command of ['give 1 108001 1', 'give 5 500306 1'])
        call('GMCommand', { command: Buffer.from(command).toString('base64') })
    const hero = state().player.heros_info.heros.find((h) => h.conf_id === 108001).guid,
        pet = state().pets.find((p) => p.config_id === 500306).guid
    store.transact(session.id, 0, (s) => {
        // Independent admitted current task battle checkpoint; no chapter replay.
        const graph = new TaskGraphs(tables).get(106021)
        s.tasks = [
            {
                task_id: 106021,
                start_time: game.clock(),
                nodes: [makeNode(graph, 16, s)],
                finish_nodes: [1, 3, 4, 9, 10, 11, 14, 15],
                reward_nodes: [],
            },
        ]
        s.tasks[0].nodes[0].client_before = true
        s.taskEpochs[106021] = 1
        delete s.pendingTaskScene
        delete s.pendingTaskStorySync
        delete s.combat
        Object.assign(s.world, {
            map_id: 100,
            pos: { x: -33740, y: 10117, z: 35659 },
            client_loaded: true,
            control_ready: hero,
        })
        const manager = s.player.group_mgrs.find((m) => m.type === 1),
            group = manager.groups.find((g) => g.id === manager.cur_group)
        group.heros = group.heros.map((_, i) => ({ hero_id: i ? '0' : hero, pet_id: i ? '0' : pet }))
        group.control = hero
    })
    let serial = 0
    const hurt = (element = 108001020, skill = 10800110) => {
        serial++
        return call('BattleInfoReduce', {
            base_time: String(ms),
            uint64_dic: [hero, target, String(300 + serial), String(element), String(skill)],
            battle_info: [
                {
                    element_info: {
                        op: 1,
                        tar_id: '2',
                        uniqueId: '3',
                        parentUniqueId: '0',
                        buff: {
                            cfg_id: 4,
                            attacker_id: '1',
                            executor_id: '2',
                            source_id: '1',
                            creator_id: '1',
                            begin_time: '0',
                            layer: 1,
                            from_type: 1,
                            from_params: skill,
                        },
                        verify_info: {
                            source_type: 1,
                            source_id: '299087223',
                            op_time: '0',
                            battle_index: String(900 + serial),
                            related_index: '0',
                        },
                    },
                },
                {
                    hurt_info: {
                        from_id: '1',
                        tar_id: '2',
                        skill_id: 5,
                        element_uniqueId: '3',
                        hp_change: -1,
                        real_damage: -1,
                        dmg_inc_id: serial,
                    },
                },
            ],
        })
    }
    hurt()
    const crossing = () => {
        if (!state().combat.serverBreaks?.[target]) hurt()
        store.transact(session.id, 0, (s) => {
            // A preceding accepted-damage checkpoint near the table threshold.
            // The next real current element/hurt must produce the window itself.
            const record = s.combat.serverBreaks[target],
                enemy = tables.find('enemy', enemyDefinition(tables, s, target).config_id)
            record.value = Math.fround((record.max * Number(enemy.kinsAtkPoint.split('|').at(-1))) / 10000) + 1
            record.weak_state = 0
        })
        return hurt()
    }
    return {
        tables,
        protocol,
        store,
        session,
        game,
        state,
        frame,
        call,
        dispatch,
        decode,
        hurt,
        crossing,
        target,
        hero,
        pet,
        advance: (value) => {
            ms += value
        },
        ms: () => ms,
    }
}

test('little Break counts both hits and subsequent damage without restarting the joint-strike timer', () => {
    const f = ordinaryFixture(),
        { target, hero } = f,
        read = (packets) => packets.filter((p) => p.id === 10797).flatMap((p) => f.decode(p).infos),
        points = () => f.state().combat.serverBreaks[target],
        jointHit = () => f.hurt(108001208, 10800126)
    try {
        f.crossing()
        const response = f.call('TeamCombineAttackBegin', { target_uuid: target, index: 1, uuid: hero })
        assert(f.decode(response.find((p) => p.id === 11229)).success)
        const first = read(jointHit()),
            start = points()
        assert.deepEqual(
            first.map((info) => info.val.weak_state),
            [3],
        )
        assert.equal(first[0].val.use_one_break, true)
        assert.equal(start.end_ms - start.start_ms, f.tables.find('enemy', 400080).kinsHitTime)
        f.advance(100)
        const second = read(jointHit())
        assert.equal(second.length, 1)
        assert.equal(second[0].val.weak_state, 3)
        assert(second[0].val.val < first[0].val.val)
        assert.equal(points().end_ms, start.end_ms)
        f.advance(start.end_ms - f.ms())
        const transition = read(f.game.tick(f.session.id, f.session))
        assert.equal(transition[0].val.weak_state, 4)
        assert.equal(transition[0].attackerId, '0')
        const follow = read(f.hurt())
        assert.equal(follow[0].val.weak_state, 4)
        assert(follow[0].val.val < second[0].val.val)
        assert.equal(points().finish_ms, start.finish_ms)
        f.advance(start.finish_ms - f.ms())
        const recovered = read(f.game.tick(f.session.id, f.session))
        assert.equal(recovered[0].val.weak_state ?? 0, 0)
        assert.equal(recovered[0].val.val, follow[0].val.val)
        assert.equal(recovered[0].attackerId, '0')
    } finally {
        f.store.close()
    }
})

test('current ordinary damage opens native11227;11229 ACK precedes end, preserves actors and can repeat after recovery', () => {
    const f = ordinaryFixture(),
        { target, hero } = f,
        request = { target_uuid: target, index: 1, uuid: hero }
    const sql = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            const generation = s.combat.enemyActivations[combatEnemyRoot(target)].generation
            s.combat.breakCombines = {
                [target]: {
                    generation,
                    kind: 'full',
                    phase: 'finisher',
                    hero_guid: hero,
                    player_id: s.player.basic_info.uid,
                    end_ms: f.ms() + 100000,
                    sum_damage: '1',
                },
            }
            delete s.combat.jointStrikeModel
        })
        const oldController = f.state()
        const retired = f.call('SkillStart', { unit_id: hero, skill: { skill_id: 10800110 }, op_time: String(f.ms()) })
        assert.equal(f.state().combat.breakCombines[target].phase, 'closed')
        assert.equal(f.state().combat.breakCombines[target].retired_reason, 'native-joint-strike-path')
        assert(retired.some((p) => p.id === 11239))
        assert(!retired.some((p) => p.id === 11243))
        assert.deepEqual(
            f.state().combat.serverBreaks,
            oldController.combat.serverBreaks,
            'retirement does not extend weakness or change HP/tasks',
        )
        assert.deepEqual(f.state().tasks, oldController.tasks)
        assert.equal(f.state().combat.entities[target].hp, oldController.combat.entities[target].hp)
        assert.throws(() => f.call('BreakCombineAttackPlayerEnd', { target_uuid: target }), {
            code: ErrorCode.FunctionClosed,
        })
        const before = f.state(),
            opened = f.crossing(),
            timer = opened.find((p) => p.id === 11227)
        assert(timer, 'a real accepted current hurt crossing kinsAtkPoint produces the native timer')
        const value = f.decode(timer)
        assert.equal(value.index, 1)
        assert.equal(value.uuid, target)
        assert.equal(value.is_little, true)
        assert.equal(BigInt(value.end_time) - BigInt(value.begin_time), 10000n)
        assert(!opened.some((p) => [11238, 11243].includes(p.id)), 'no inferred ultimate/finisher window')
        assert.equal(f.state().combat.entities[target].hp, before.combat.entities[target].hp - 1)
        const failed = f.call('TeamCombineAttackBegin', { ...request, index: 2 })
        assert.equal(f.decode(failed.find((p) => p.id === 11229)).success ?? false, false)
        assert(!failed.some((p) => p.id === 11228))
        const checkpoint = f.state(),
            disk = sql(),
            frame = f.frame('TeamCombineAttackBegin', request),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(11228).rsp) throw Error('native-joint-end-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.dispatch(frame), /native-joint-end-codec/)
            assert.deepEqual(f.state(), checkpoint, 'after-ACK push encoding failure rolls back the whole admission')
            assert.deepEqual(sql(), disk)
        } finally {
            f.protocol.encode = encode
        }
        const accepted = f.dispatch(frame)
        assert.equal(f.decode(accepted.find((p) => p.id === 11229)).success, true)
        assert(
            accepted.findIndex((p) => p.id === 11229) < accepted.findIndex((p) => p.id === 11228),
            'native callback checks captured index/end before CastJointStrikeSkill',
        )
        assert.deepEqual(f.state().player, checkpoint.player)
        assert.deepEqual(f.state().tasks, checkpoint.tasks)
        assert.equal(f.state().combat.entities[target].hp, checkpoint.combat.entities[target].hp)
        assert(
            !accepted.some((p) => [11238, 11241, 11243, 11102].includes(p.id)),
            'ACK leaves paired animation to native JointStrike',
        )
        const admitted = f.state()
        assert(!f.dispatch(frame).some((p) => p.id === 11228), 'same request cannot clear the window a second time')
        assert.deepEqual(f.state().combat.jointStrikes, admitted.combat.jointStrikes)
        f.call('CombineAttackEnd', { attack_id: hero, target_id: target })
        assert.equal(f.state().combat.jointStrikes[target].phase, 'closed')
        assert.equal(
            f.decode(f.call('TeamCombineAttackBegin', request).find((p) => p.id === 11229)).success ?? false,
            false,
        )
        f.advance(82000)
        f.game.tick(f.session.id, f.session)
        assert(
            f.crossing().some((p) => p.id === 11227),
            'same target/index can reopen on a later actual crossing',
        )
        assert.equal(f.decode(f.call('TeamCombineAttackBegin', request).find((p) => p.id === 11229)).success, true)
        f.advance(10001)
        f.game.tick(f.session.id, f.session)
        assert.equal(
            f.state().combat.jointStrikes[target].phase,
            'closed',
            'abandoned animation cannot hold Break forever',
        )
        assert(f.crossing().some((p) => p.id === 11227))
        f.store.transact(f.session.id, 0, (s) => {
            s.combat.enemyActivations[combatEnemyRoot(target)].generation++
        })
        assert.equal(
            f.decode(f.call('TeamCombineAttackBegin', request).find((p) => p.id === 11229)).success ?? false,
            false,
            'a new incarnation cannot inherit a stale window',
        )
        assert.throws(() => f.call('TeamCombineAttackBegin', { ...request, uuid: target }), {
            code: ErrorCode.InvalidLogic,
        })
    } finally {
        f.store.close()
    }
})

test('official activity temporary pair uses11229 and native hero208/pet601 skills without spending ultimate SP', () => {
    const f = permanentFixture('native-joint-strike-cultivation-current')
    try {
        f.unlock()
        f.start()
        f.atTrial(3)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 301 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('StartDungeonClientOk')
        const jointTarget = () =>
            Object.values(f.state().combat.entities).find(
                (e) =>
                    e.object_id &&
                    e.hp > 0 &&
                    f.state().combat.enemyActivations[combatEnemyRoot(e.uuid)]?.active &&
                    f.tables.find('enemy', enemyDefinition(f.tables, f.state(), e.uuid)?.config_id)?.hpBarWeakness ===
                        1,
            )
        for (let wave = 0; !jointTarget() && wave < 4; wave++) f.kill()
        const state = f.state(),
            manager = activeFormationManager(state),
            group = manager.groups.find((g) => g.id === manager.cur_group),
            slot = group.heros.find((s) => s.hero_id === group.control),
            hero = slot.hero_id,
            pet = slot.pet_id,
            target = jointTarget()?.uuid,
            definition = enemyDefinition(f.tables, state, target),
            enemy = f.tables.find('enemy', definition.config_id)
        assert.equal(Number(BigInt(hero) >> 56n), 5)
        assert.equal(Number(BigInt(pet) >> 56n), 9)
        assert.equal(enemy.hpBarWeakness, 1)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.heros_info.battle_infos.find((h) => h.hero_id === hero).sp = 100
        })
        const pushes = []
        f.store.transact(f.session.id, 0, (s) => {
            const generation = s.combat.enemyActivations[combatEnemyRoot(target)].generation
            // Only the preceding weakness checkpoint is qualified here. The
            // permanent-pair test above verifies the real hurt-to-window path.
            observeJointStrikePoints(
                {
                    state: s,
                    tables: f.tables,
                    now: f.game.clock(),
                    push: (name, value) => pushes.push({ name, value }),
                },
                target,
                { value: 10000 },
                { value: 6999, max: 10000, weak_state: 0, generation },
            )
        })
        assert.equal(pushes[0].name, 'SCProtoTeamCombineAttackTimerBegin')
        const before = f.state(),
            packets = f.call('TeamCombineAttackBegin', { target_uuid: target, index: 1, uuid: hero }),
            ack = packets.find((p) => p.id === 11229)
        assert.equal(f.protocol.decode(f.protocol.byId.get(11229).rsp, ack.payload).success, true)
        assert(packets.indexOf(ack) < packets.findIndex((p) => p.id === 11228))
        // Captured official paired actions, not a synthesized LINK_SKILL19999993.
        for (const [unit_id, skill_id] of [
            [hero, 10101026],
            [pet, 50030604],
        ]) {
            f.call('SkillStart', { unit_id, skill: { skill_id, cast_mask: 0 }, op_time: String(f.game.clock() * 1000) })
            assert.equal(f.state().combat.skills[unit_id].skill.skill_id, skill_id)
        }
        assert.deepEqual(f.state().player.heros_info.battle_infos, before.player.heros_info.battle_infos)
        let once, twice
        f.store.transact(f.session.id, 0, (s) => {
            const c = { state: s, now: f.game.clock() }
            once = consumeJointStrikeHit(c, target, pet)
            twice = consumeJointStrikeHit(c, target, hero)
        })
        assert.equal(once, true, 'bound temporary pet can apply the native one-break impulse')
        assert.equal(twice, false, 'the paired hero cannot apply the same impulse again')
        for (const [unit_id, skill_id] of [
            [hero, 10101026],
            [pet, 50030604],
        ])
            f.call('SkillStop', { unit_id, skill_id: String(skill_id), op_time: String(f.game.clock() * 1000) })
        const end = f.call('CombineAttackEnd', { attack_id: hero, target_id: target })
        assert.equal(f.state().combat.jointStrikes[target].phase, 'closed')
        assert(!end.some((p) => [11242, 11243].includes(p.id)))
        assert.deepEqual(f.state().tasks, before.tasks)
        assert.equal(f.state().combat.entities[target].hp, before.combat.entities[target].hp)
    } finally {
        f.store.close()
    }
})
