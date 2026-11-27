import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current shared skills relay once to peers,bind real control and preserve a newer cast against a late stop', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        skillId = pairs(heroBattleConfig(tables, hero(1)).skillList).get(4),
        npcSkill = [...pairs(tables.find('enemy', run().encounter.entities[enemy].config_id).skillList).values()][0],
        stamp = BigInt(f.now()) * 1000n + 20n,
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        starts = (packets) => packets.filter((packet) => packet.id === id('SCProtoSkillStartSync')),
        stops = (packets) => packets.filter((packet) => packet.id === id('CSProtoSkillStopSync')),
        sp = () => f.state(1).player.heros_info.battle_infos.find((row) => row.hero_id === hero(1).guid).sp,
        start = (unit, program, index, offset = 0n) => ({
            unit_id: unit,
            skill: {
                skill_id: program,
                angle: 1234,
                posx: 100,
                posy: 200,
                posz: -300,
                index,
                begin_time: String(stamp + offset),
                cd_time_p: String(stamp + offset + 5000n),
                lock_id: unit === enemy ? hero(1).guid : enemy,
                play_timeline: true,
            },
            op_time: String(stamp + offset),
            verify_info: {
                battle_index: String(index),
                source_type: 1,
                source_id: '-7',
                op_time: String(stamp + offset),
            },
        }),
        stop = (unit, program, index, offset) => ({
            unit_id: unit,
            skill_id: String(program),
            op_time: String(stamp + offset),
            verify_info: {
                battle_index: '0',
                related_index: String(index),
                source_type: 1,
                source_id: '-7',
                op_time: String(stamp + offset),
            },
        })
    try {
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        f.call(0, 'WorldObjInteract', {
            objs: [
                {
                    obj: {
                        obj_id: f.compiled.stages[0].row.id,
                        complete: true,
                        state_data: { complete: true, step: 1 },
                    },
                },
            ],
        })
        // Explicit current SP qualification;entry and all casts/control/HP
        // transitions below use real dispatch,not a prewritten cast or death.
        const fillSp = () =>
            f.store.transact(f.id(1), 0, (state) => {
                state.player.heros_info.battle_infos.find((row) => row.hero_id === hero(1).guid).sp = 50
            })
        fillSp()
        const first = start(hero(1).guid, skillId, 501),
            peerBefore = structuredClone(f.state(0)),
            sent = starts(f.call(1, 'SkillStart', first))
        assert.equal(sent.length, 1)
        assert.equal(
            sent[0].recipient,
            f.id(0),
            'The origin already plays locally and must not receive a duplicate start',
        )
        assert.deepEqual(decode(sent[0]), { unit_id: first.unit_id, skill: first.skill, op_time: first.op_time })
        assert.equal(sp(), 0)
        assert.deepEqual(f.state(0), peerBefore)
        const afterFirst = structuredClone(run())
        assert.equal(starts(f.call(1, 'SkillStart', first)).length, 0)
        assert.deepEqual(run(), afterFirst)
        assert.throws(
            () => f.call(1, 'SkillStart', { ...first, skill: { ...first.skill, angle: 999 } }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        f.call(1, 'SkillStart', start(hero(1).guid, skillId, 502, 1n))
        assert.equal(stops(f.call(1, 'SkillStop', stop(hero(1).guid, skillId, 501, 2n))).length, 0)
        assert.equal(run().encounter.skill_sync[hero(1).guid].active.battle_index, '502')
        const ended = stops(f.call(1, 'SkillStop', stop(hero(1).guid, skillId, 502, 3n)))
        assert.equal(ended.length, 1)
        assert.equal(ended[0].recipient, f.id(0))
        assert.equal(decode(ended[0]).skill_id, skillId)
        assert.equal(run().encounter.skill_sync[hero(1).guid].active, undefined)
        assert.equal(f.state(1).combat.skills[hero(1).guid], undefined)
        assert.throws(
            () => f.call(0, 'SkillStart', first),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const npcCast = start(enemy, npcSkill, 700),
            privateSkills = structuredClone(f.state(0).combat.skills)
        assert.throws(
            () => f.call(1, 'SkillStart', npcCast),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const npcSent = starts(f.call(0, 'SkillStart', npcCast))
        assert.equal(npcSent.length, 1)
        assert.equal(npcSent[0].recipient, f.id(1))
        assert.deepEqual(
            f.state(0).combat.skills,
            privateSkills,
            'A shared NPC cast belongs to the canonical encounter',
        )
        const pose = { uuid: enemy, skill_id: npcSkill, pos: { x: 1, y: 2, z: 3 }, rotation: { y: 50 } }
        assert.throws(
            () => f.call(1, 'SkillTimelinePosInfo', pose),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert(
            f.call(0, 'SkillTimelinePosInfo', pose).some((packet) => packet.id === id('SCProtoSkillTimelinePosInfo')),
        )
        f.call(0, 'BattleInfoReduce', {
            base_time: String(stamp + 10n),
            uint64_dic: [hero(1).guid, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -0x7fffffff, dmg_inc_id: 1 } }],
        })
        assert.equal(run().encounter.skill_sync[enemy].active, undefined)
        assert.equal(stops(f.call(0, 'SkillStop', stop(enemy, npcSkill, 700, 11n))).length, 0)
        fillSp()
        const beforeFailure = structuredClone(run()),
            ownBeforeFailure = structuredClone(f.state(1)),
            originalPacket = f.game.packet,
            retry = start(hero(1).guid, skillId, 503, 12n)
        let observedWrite = false
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoSkillStartSync') {
                    observedWrite = run().encounter.skill_sync[hero(1).guid].active.battle_index === '503'
                    throw Error('injected-shared-skill-output')
                }
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(1, 'SkillStart', retry), /injected-shared-skill-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(observedWrite)
        assert.deepEqual(run(), beforeFailure)
        assert.deepEqual(f.state(1), ownBeforeFailure)
        assert.equal(sp(), 50)
        assert.equal(starts(f.call(1, 'SkillStart', retry)).length, 1)
        assert.equal(sp(), 0)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
