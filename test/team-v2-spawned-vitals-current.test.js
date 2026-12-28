import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current full summon property capture initializes float HP and applies owner damage once without reviving dead actors', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        stamp = BigInt(f.now()) * 1000n + 20n,
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload)
    let summon
    const row = () => run().encounter.summons[summon],
        report = (change, index) => ({
            base_time: String(stamp + BigInt(index)),
            uint64_dic: [enemy, summon],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: change, dmg_inc_id: index } }],
        }),
        force = (value, offset) =>
            f.call(1, 'BattleInfoReduce', {
                base_time: String(stamp + BigInt(offset)),
                battle_info: [
                    {
                        attr_change: {
                            uuid: summon,
                            attrButeInfos: [{ attrId: 5, attr_values: [{ attr_type: 6, value }] }],
                        },
                    },
                ],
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
        const request = {
                unit_id: hero(1).guid,
                op_time: String(stamp),
                summon_info: {
                    config_id: run().encounter.entities[enemy].config_id,
                    summon_type: 1,
                    lv: 1,
                    skill_id: pairs(heroBattleConfig(tables, hero(1)).skillList).get(4),
                    attrButeInfos: [
                        {
                            attrId: 5,
                            attr_values: [
                                { attr_type: 0, value: 210.75 },
                                { attr_type: 1, value: 7.5 },
                                { attr_type: 2, value: 0.25 },
                                { attr_type: 3, value: 1.25 },
                                { attr_type: 4, value: 2.5 },
                                { attr_type: 5, value: 0.5 },
                                { attr_type: 3, attr_tag: 99, value: 10000 },
                                { attr_type: 6, value: 0 },
                            ],
                        },
                        {
                            attrId: 1,
                            attr_values: [
                                { attr_type: 0, value: 10 },
                                { attr_type: 6, value: 0 },
                            ],
                        },
                    ],
                },
                verify_info: { battle_index: '9007199254740993', source_type: 1, source_id: '-1' },
            },
            privateNpcs = structuredClone(f.state(1).combat.entities),
            assets = structuredClone({ player: f.state(1).player, pets: f.state(1).pets }),
            packets = f.call(1, 'CreateSummon', request)
        summon = decode(packets.find((packet) => packet.id === id('SCProtoCreateSummon'))).unit_id
        // Source arithmetic: ((210.75*1.25+7.5+1.25)*1.5+2.5)
        // is410.78125;AliveProperty HP conv.i4 yields410. Nonzero tags
        // are excluded by GetValue(null),and MP NPC scaling must not repeat.
        assert.equal(row().vitals.hp, 410)
        assert.equal(row().vitals.max_hp, 410)
        assert.equal(row().vitals.force_active, false)
        const peer = decode(packets.find((packet) => packet.id === id('SCProtoObjAppearNtf'))).obj.obj_data[0]
            .cli_battle_data
        assert.equal(peer.fobj_base_data.hp, 410)
        for (const property of peer.attr_infos)
            assert.equal(
                property.attr_values.find((value) => value.attr_type === 6).value,
                -100000,
                'A fresh inactive force0 must not turn the remote property into forced zero',
            )
        const hit = f.call(1, 'BattleInfoReduce', report(-7, 1))
        assert.equal(row().vitals.hp, 403)
        assert(
            hit.some(
                (packet) =>
                    packet.id === id('CSProtoObjBattleInfoSync') &&
                    decode(packet).infos.some((value) => value.uuid === summon && value.hp === 403),
            ),
        )
        f.call(1, 'BattleInfoReduce', report(-7, 1))
        assert.equal(row().vitals.hp, 403, 'Damage receipt must precede the spawned HP mutation')
        assert.throws(
            () => f.call(0, 'BattleInfoReduce', report(-1, 2)),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        force(500, 3)
        assert.equal(row().vitals.max_hp, 500)
        assert.equal(row().vitals.hp, 403, 'Changing maxHP must not invent a heal')
        force(0, 4)
        assert.equal(row().vitals.max_hp, 0, 'An explicit live force0 differs from the creation exporter default')
        assert.equal(row().vitals.hp, 403)
        force(-100000, 5)
        assert.equal(row().vitals.max_hp, 410)
        assert.equal(row().vitals.force_active, false)
        const before = structuredClone(run()),
            ownerBefore = structuredClone(f.state(1)),
            originalPacket = f.game.packet
        let wrote = false
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoObjBattleInfoSync' && args[0].infos?.some((value) => value.uuid === summon)) {
                    wrote = row().vitals.hp === 400
                    throw Error('injected-spawned-hp-output')
                }
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(1, 'BattleInfoReduce', report(-3, 6)), /injected-spawned-hp-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(wrote)
        assert.deepEqual(run(), before)
        assert.deepEqual(f.state(1), ownerBefore)
        f.call(1, 'BattleInfoReduce', report(-3, 6))
        assert.equal(row().vitals.hp, 400)
        f.call(1, 'ObjHatredIncSync', { inc: true, info: { id: summon, target_obj_ids: [enemy], player_obj_ids: [] } })
        f.call(1, 'BattleInfoReduce', report(-400, 7))
        assert.equal(row().vitals.hp, 0)
        assert.equal(row().vitals.alive_state, 1)
        assert.equal(f.state(1).combat.hatred.objects[summon], undefined)
        f.call(1, 'BattleInfoReduce', report(10, 8))
        assert.equal(row().vitals.hp, 0, 'A late heal is not a recovered summon revival contract')
        const replay = f.call(1, 'MultiCampaignPlayerLoadFinish')
        assert(!replay.some((packet) => packet.id === id('SCProtoNormalWorldBatchObjAppearSync')))
        assert.deepEqual(f.state(1).combat.entities, privateNpcs)
        assert.deepEqual({ player: f.state(1).player, pets: f.state(1).pets }, assets)
        assert.equal(run().phase, 'playing', 'A summon death must not complete the configured enemy wave')
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
