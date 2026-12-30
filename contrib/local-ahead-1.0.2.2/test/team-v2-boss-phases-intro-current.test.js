import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { enemyHpView } from '../src/enemy-hp-phases.js'
import { ErrorCode } from '../src/error-codes.js'

const decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)

// Crisis10101 is the current data shape that exercises both remaining branches:
// stage5 is the boss interaction marker and stage6 carries enemy_pack20002003
// with hpIndex "2|3" (F069: 11466/11467/11468/10010 are the client handshake).
test('shared boss marker waits for every participant 11468 before the multi-phase boss and publishes 10010', () => {
    let nextIndex = 1
    const f = sharedSceneFixture({ typ: 1, target: 10101 }),
        id = (name) => protocol.byName.get(name).id,
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control.guid,
        stamp = () => String(f.now() * 1000 + 20),
        stand = (who, stage) => {
            const xyz = String(stage.row.position).split('|').map(Number)
            assert.equal(xyz.length, 3)
            f.store.transact(f.id(who), 0, (state) => {
                state.world.pos = { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) }
            })
        },
        marker = (who, stage) => {
            stand(who, stage)
            return f.call(who, 'WorldObjInteract', {
                objs: [
                    {
                        obj: { obj_id: stage.row.id, complete: true, state_data: { step: 1, complete: true } },
                        interact_type: 0,
                    },
                ],
            })
        },
        waveIds = (stage) =>
            Object.keys(run().encounter.entities).filter(
                (uuid) => Number(BigInt(uuid) & 0xffffffffn) === stage.row.id,
            ),
        reduce = (rows) =>
            f.call(0, 'BattleInfoReduce', {
                base_time: stamp(),
                uint64_dic: [hero(1), ...rows.map((row) => row.uuid)],
                battle_info: rows.map((row, index) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: String(index + 2),
                        hp_change: row.delta,
                        dmg_inc_id: nextIndex++,
                    },
                })),
            }),
        killWave = (stage) => reduce(waveIds(stage).map((uuid) => ({ uuid, delta: -0x7fffffff })))
    try {
        const [stage1, wave2, stage3, wave4, stage5, boss6] = f.compiled.stages
        assert.equal(stage1.type, 13)
        assert.equal(wave2.type, 50)
        assert.equal(stage3.type, 13)
        assert.equal(wave4.type, 50)
        assert.equal(stage5.type, 13)
        assert.equal(boss6.type, 50)
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        marker(0, stage1)
        killWave(wave2)
        marker(0, stage3)
        killWave(wave4)
        assert.equal(run().encounter.stage_index, stage5.index)
        const introPackets = marker(0, stage5),
            intro = run().encounter.intro
        assert.equal(run().encounter.stage_index, stage5.index, 'The marker stage stays canonical during the intro')
        assert.equal(run().encounter.control, null)
        assert.equal(intro.next_index, boss6.index)
        assert.deepEqual(intro.done, [])
        const notices = (packets) =>
            packets
                .filter((packet) => packet.id === id('SCProtoAbyssBossIntro'))
                .map((packet) => [packet.recipient ?? f.id(0), decode(packet)])
        assert.deepEqual(
            notices(introPackets).sort((a, b) => a[0] - b[0]),
            [
                [f.id(0), { stage_id: intro.stage_id, target_id: intro.target_id }],
                [f.id(1), { stage_id: intro.stage_id, target_id: intro.target_id }],
            ],
            'Every participant receives the exact issued intro',
        )
        assert.throws(
            () => f.call(1, 'AbyssBossIntroDone', { stage_id: intro.stage_id + 1 }),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        f.call(1, 'AbyssBossIntroDone', { stage_id: intro.stage_id })
        assert.equal(run().encounter.stage_index, stage5.index, 'One acknowledgement is not the whole barrier')
        assert.deepEqual(run().encounter.intro.done, [f.id(1)])
        assert.equal(run().encounter.control, null)
        const granted = f.call(0, 'AbyssBossIntroDone', { stage_id: intro.stage_id }),
            after = run()
        assert.equal(after.encounter.intro, undefined)
        assert.equal(after.encounter.stage_index, boss6.index)
        assert.equal(after.encounter.control.object_id, boss6.row.id)
        assert.equal(after.encounter.control.player_id, f.id(0))
        // Initial phase sync accompanies every canonical battle replay.
        const initial = granted
            .filter((packet) => packet.id === id('CSProtoObjBattlePhaseInfoSync'))
            .flatMap((packet) => decode(packet).infos)
        assert(initial.length >= 1 && initial.every((info) => info.phase === 0))
        const bossId = waveIds(boss6)[0],
            boss = after.encounter.entities[bossId]
        assert.equal(boss.hp_phases.reduce((a, b) => a + b, 0), boss.max_hp)
        const firstBar = boss.hp_phases[0],
            crossed = reduce([{ uuid: bossId, delta: -(firstBar + 1) }]),
            phasePackets = crossed.filter((packet) => packet.id === id('CSProtoObjBattlePhaseInfoSync')),
            phases = [
                ...new Map(
                    phasePackets.map((packet) => [
                        packet.recipient ?? f.id(0),
                        decode(packet).infos.map((info) => [
                            info.uuid,
                            info.phase,
                            info.base_hp,
                            info.extra_hp,
                            info.max_hp,
                        ]),
                    ]),
                ).values(),
            ],
            hpRows = crossed
                .filter((packet) => packet.id === id('CSProtoObjBattleInfoSync'))
                .flatMap((packet) => decode(packet).infos)
                .filter((info) => info.uuid === bossId)
        assert.equal(phases.length, 2, 'Both participants receive the phase sync')
        assert(
            phases.every(
                (infos) =>
                    JSON.stringify(infos) === JSON.stringify([[bossId, 1, boss.hp_phases[1], 0, boss.hp_phases[1]]]),
            ),
            'Each participant receives one 10010 with the new phase base',
        )
        const now = run().encounter.entities[bossId],
            view = enemyHpView(boss, now.hp)
        assert.equal(view.phase, 1)
        assert.equal(now.hp, boss.max_hp - firstBar - 1, 'Aggregate HP is the real reduced value')
        assert(hpRows.length && hpRows.every((info) => info.hp === view.hp), '10009 carries the phase-local bar')
        // A reconnect replays the current phase, not the aggregate.
        const replay = f
            .call(0, 'MultiCampaignPlayerLoadFinish')
            .filter((packet) => packet.id === id('CSProtoObjBattlePhaseInfoSync'))
            .flatMap((packet) => decode(packet).infos)
        assert(replay.some((info) => info.uuid === bossId && info.phase === 1 && info.max_hp === boss.hp_phases[1]))
    } finally {
        f.close()
    }
})

test('an automatic crisis boss transition enters the same intro barrier and replays 11467 on reconnect', () => {
    const f = sharedSceneFixture({ typ: 1, target: 10301 }),
        id = (name) => protocol.byName.get(name).id,
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control.guid,
        stamp = () => String(f.now() * 1000 + 20),
        waveIds = (stage) =>
            Object.keys(run().encounter.entities).filter(
                (uuid) => Number(BigInt(uuid) & 0xffffffffn) === stage.row.id,
            ),
        killWave = (stage) => {
            const ids = waveIds(stage)
            return f.call(0, 'BattleInfoReduce', {
                base_time: stamp(),
                uint64_dic: [hero(1), ...ids],
                battle_info: ids.map((uuid, index) => ({
                    hurt_info: {
                        from_id: '1',
                        tar_id: String(index + 2),
                        hp_change: -0x7fffffff,
                        dmg_inc_id: next++,
                    },
                })),
            })
        }
    let next = 1
    try {
        const [stage1, wave2, wave3, boss4] = f.compiled.stages
        assert.deepEqual(
            [stage1.type, wave2.type, wave3.type, boss4.type],
            [13, 50, 50, 50],
        )
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        const xyz = String(stage1.row.position).split('|').map(Number)
        f.store.transact(f.id(0), 0, (state) => {
            state.world.pos = { x: Math.round(xyz[0] * 100), y: Math.round(xyz[1] * 100), z: Math.round(xyz[2] * 100) }
        })
        f.call(0, 'WorldObjInteract', {
            objs: [
                {
                    obj: { obj_id: stage1.row.id, complete: true, state_data: { step: 1, complete: true } },
                    interact_type: 0,
                },
            ],
        })
        assert.equal(run().encounter.stage_index, wave2.index)
        killWave(wave2)
        assert.equal(run().encounter.stage_index, wave3.index)
        const packets = killWave(wave3),
            after = run()
        assert.equal(after.encounter.stage_index, wave3.index, 'The last wave stays canonical while intro is pending')
        assert.equal(after.encounter.control, null)
        assert.equal(after.encounter.intro.next_index, boss4.index)
        assert(
            packets
                .filter((packet) => packet.id === id('SCProtoAbyssBossIntro'))
                .length === 2,
            'Both participants receive the automatic intro',
        )
        const replay = f
            .call(1, 'MultiCampaignPlayerLoadFinish')
            .filter((packet) => packet.id === id('SCProtoAbyssBossIntro'))
            .map(decode)
        assert.deepEqual(replay, [
            { stage_id: after.encounter.intro.stage_id, target_id: after.encounter.intro.target_id },
        ])
        f.call(0, 'AbyssBossIntroDone', { stage_id: after.encounter.intro.stage_id })
        f.call(1, 'AbyssBossIntroDone', { stage_id: after.encounter.intro.stage_id })
        assert.equal(run().encounter.stage_index, boss4.index)
        assert.equal(run().encounter.control.object_id, boss4.row.id)
    } finally {
        f.close()
    }
})
