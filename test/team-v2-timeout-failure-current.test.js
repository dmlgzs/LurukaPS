import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current loss status reaches failure settlement and a proven shared timeout stops combat atomically without awarding a win', () => {
    const id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        loss = (packets) => packets.filter((packet) => packet.id === id('CSProtoCurMultiCampaignInfoSync')).map(decode),
        f = sharedSceneFixture({
            prepare(fixture) {
                const dungeon = tables.find('dungeon_material', 10101)
                fixture.call(0, 'MultiCampaignCreate', { dungeon_id: dungeon.dungeonId, scene_type: 12 })
                const serial = fixture.state(0).entrust.run.instance_id,
                    packets = fixture.call(0, 'EndDungeonScene', { result: 4 })
                assert.equal(loss(packets).at(-1).status, 5, 'CST_LOSE4 maps to MCST_LOSE5,not QUIT1')
                const ended = fixture.state(0).entrust.run.end_time
                fixture.call(0, 'EndDungeonScene', { result: 4 })
                assert.equal(fixture.state(0).entrust.run.end_time, ended)
                fixture.call(0, 'MultiCampaignRestart')
                assert.equal(fixture.state(0).entrust.run.status, 2)
                assert.equal(fixture.state(0).entrust.run.instance_id, serial + 1)
                fixture.call(0, 'CampaignQuit')
            },
        }),
        runId = f.room().run_id,
        run = () => f.runs.read(runId),
        assets = (who) => structuredClone({ player: f.state(who).player, pets: f.state(who).pets }),
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString()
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
        const started = run().encounter.battle_start_time,
            states = [0, 1].map((who) => assets(who)),
            npc = structuredClone(run().encounter.entities),
            hero = currentMapFormation(f.state(0)).control,
            report = {
                base_time: String(f.now() * 1000 + 20),
                uint64_dic: [hero.guid, enemy],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
            }
        f.advance(359)
        assert.throws(
            () => f.call(0, 'EndDungeonScene', { result: 4 }),
            (error) => error.code === ErrorCode.FunctionClosed,
            'Unrecovered all-dead predicate is not invented as satisfied',
        )
        assert.equal(run().phase, 'playing')
        f.advance(1)
        const before = structuredClone(run()),
            profiles = [0, 1].map((who) => structuredClone(f.state(who))),
            original = f.game.packet
        let written = false
        try {
            f.game.packet = function (name, value, ...rest) {
                if (name === 'CSProtoCurMultiCampaignInfoSync' && value.status === 5) {
                    written = run().phase === 'failed'
                    throw Error('injected-timeout-failure-output')
                }
                return original.call(this, name, value, ...rest)
            }
            assert.throws(() => f.call(0, 'BattleInfoReduce', report), /injected-timeout-failure-output/)
        } finally {
            f.game.packet = original
        }
        assert(written)
        assert.deepEqual(run(), before)
        assert.deepEqual(
            [0, 1].map((who) => f.state(who)),
            profiles,
        )
        const failed = f.call(0, 'EndDungeonScene', { result: 4 }),
            saved = run()
        assert.equal(saved.phase, 'failed')
        assert.equal(saved.failure.started_at, started)
        assert.equal(saved.failure.at, started + 360)
        assert.equal(saved.encounter.control, null)
        assert.deepEqual(saved.encounter.entities, npc, 'Timeout is not a fabricated monster kill')
        for (const who of [0, 1]) {
            assert.equal(f.state(who).entrust.run.status, 4)
            assert.equal(f.state(who).entrust.run.battle_complete, undefined)
            assert.equal(f.state(who).entrust.run.shared_failure.id, saved.id)
            assert(
                loss(
                    failed.filter((packet) => packet.recipient === f.id(who) || (!packet.recipient && who === 0)),
                ).some((data) => data.status === 5),
            )
            assert.deepEqual(assets(who), states[who], 'Failure cannot grant or debit victory assets')
        }
        f.call(0, 'BattleInfoReduce', report)
        assert.deepEqual(run(), saved, 'Late combat cannot restart or damage the failed encounter')
        const skill = pairs(heroBattleConfig(tables, hero).skillList).get(4),
            late = f.call(0, 'SkillStart', {
                unit_id: hero.guid,
                op_time: String(f.now() * 1000 + 1),
                skill: { skill_id: skill },
                verify_info: { battle_index: '901', source_type: 1, source_id: '-1' },
            })
        assert(!late.some((packet) => packet.id === id('SCProtoSkillStartSync')))
        assert.throws(
            () => f.call(0, 'MultiCampaignRestart'),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        const replay = f.call(1, 'EnterDungeonScene', { scene_id: saved.map_id, creator_id: saved.captain })
        assert(loss(replay).some((data) => data.status === 5))
        f.advance(1)
        f.call(1, 'EndDungeonScene', { result: 4 })
        assert.equal(run().failure.at, saved.failure.at)
        assert.throws(
            () => f.call(0, 'StaminaBoxGet', { box_id: f.compiled.route.chest.id, times: 1 }),
            (error) =>
                error.code === ErrorCode.InvalidArgument && error.message === 'Shared dungeon enemies are not defeated',
            'A real configured chest must be refused for lack of victory,not an unrelated fixture error',
        )
        for (const who of [0, 1]) f.call(who, 'CampaignQuit')
        assert.equal(run().phase, 'closed')
        assert.equal(f.room().state, 1)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
