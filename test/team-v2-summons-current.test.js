import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'
import { ErrorCode } from '../src/error-codes.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'

test('current shared summon ack,control and appearance stay separate and retries/removal cannot create ghost actors', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        skillId = pairs(heroBattleConfig(tables, hero(1)).skillList).get(4),
        stamp = BigInt(f.now()) * 1000n + 20n,
        index = '9007199254740993',
        independent = ((17n << 56n) | (7n << 32n) | BigInt(f.id(1))).toString(),
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        snapshots = () =>
            [0, 1].map((who) => {
                const state = f.state(who)
                return structuredClone({ player: state.player, pets: state.pets })
            }),
        request = {
            unit_id: hero(1).guid,
            op_time: String(stamp),
            summon_info: {
                unit_id: independent,
                config_id: 0,
                summon_type: 3,
                skill_id: skillId,
                skill_track_id: '-7',
                skill_start_frame: 3,
                pos_x: 100,
                pos_y: 200,
                pos_z: -300,
                dir_y: 9000,
            },
            verify_info: {
                battle_index: index,
                related_index: '0',
                source_type: 1,
                source_id: '-9',
                op_time: String(stamp + 1n),
            },
        }
    const models = [0, 1].map(() => ({
        actors: new Set([hero(0).guid, hero(1).guid, enemy]),
        control: new Set(),
        success: new Map(),
        creates: new Map(),
        pending: new Set(),
    }))
    const consumeAppearance = (who, value, normalOwnerGrant) => {
        const model = models[who],
            data = value.obj.obj_data[0].cli_battle_data,
            info = data.summon_base_data,
            uid = data.unit_id
        assert.equal(value.agent_type, 7)
        assert.equal(value.obj.obj_type, 17)
        assert.equal(value.obj.obj_id, 0)
        assert(!Object.hasOwn(data.fobj_base_data, 'hp'))
        assert(!Object.hasOwn(data.fobj_base_data, 'sp'))
        if (normalOwnerGrant) model.control.add(uid)
        // Current060007ec consumes owner success before checking an existing
        // entity. Ordinary peer appearance does not grant main control.
        if (model.success.has(info.battle_index)) {
            model.success.delete(info.battle_index)
            return
        }
        if (model.actors.has(uid)) return
        assert(model.actors.has(info.top_unit_id), 'Native summon creation needs its real parent')
        model.actors.add(uid)
        model.creates.set(uid, (model.creates.get(uid) ?? 0) + 1)
    }
    const consume = (packets, sender) => {
        for (const packet of packets) {
            const who = (packet.recipient ?? f.id(sender)) === f.id(0) ? 0 : 1,
                model = models[who]
            if (packet.id === id('SCProtoCreateSummon')) {
                const value = decode(packet)
                if (value.unit_id === '0') continue
                assert(!model.success.has(value.battle_index), 'Native Dictionary.Add must not see a duplicate ack key')
                model.success.set(value.battle_index, value.unit_id)
                model.control.add(value.unit_id)
                // Current0600deb6 completes an actual pending local object;
                // an arbitrary ack alone must not construct a missing one.
                if (model.pending.delete(value.battle_index) && !model.actors.has(value.unit_id)) {
                    model.actors.add(value.unit_id)
                    model.creates.set(value.unit_id, 1)
                }
            } else if (packet.id === id('SCProtoNormalWorldBatchObjAppearSync')) {
                for (const value of decode(packet).obj) consumeAppearance(who, value, true)
            } else if (packet.id === id('SCProtoObjAppearNtf') && decode(packet).agent_type === 7)
                consumeAppearance(who, decode(packet), false)
            else if (packet.id === id('CSProtoRemoveSummonSync')) {
                const value = decode(packet)
                model.actors.delete(value.unit_id)
                model.control.delete(value.unit_id)
            }
        }
    }
    try {
        const initial = snapshots(),
            privateNpcs = [0, 1].map((who) => structuredClone(f.state(who).combat.entities))
        // Native SendCreateIndependent already has its client-generated object.
        models[1].actors.add(independent)
        models[1].creates.set(independent, 1)
        const created = f.call(1, 'CreateSummon', request)
        consume(created, 1)
        const ackAt = created.findIndex((packet) => packet.id === id('SCProtoCreateSummon')),
            localAt = created.findIndex((packet) => packet.id === id('SCProtoNormalWorldBatchObjAppearSync'))
        assert(ackAt >= 0 && localAt > ackAt)
        assert.equal(created[ackAt].recipient, f.id(1))
        assert(
            !created.some(
                (packet) => packet.id === id('SCProtoNormalWorldBatchObjAppearSync') && packet.recipient === f.id(0),
            ),
        )
        assert(models[1].control.has(independent))
        assert(!models[0].control.has(independent))
        assert(models.every((model) => model.actors.has(independent) && model.success.size === 0))
        const value = decode(created.find((packet) => packet.id === id('SCProtoObjAppearNtf'))).obj.obj_data[0]
            .cli_battle_data
        assert.equal(value.summon_base_data.skill_track_id, '-7')
        assert.equal(value.summon_base_data.top_unit_id, hero(1).guid)
        assert.equal(value.summon_base_data.battle_index, index)
        assert.throws(
            () =>
                f.call(1, 'CreateBullet', {
                    unit_id: hero(1).guid,
                    op_time: String(stamp),
                    bullet_info: [
                        { bullet_id: independent, config_id: currentBulletCatalogue(tables).values().next().value.id },
                    ],
                }),
            (error) => error.code === ErrorCode.InvalidTarget,
            'A real summon GUID cannot be reused as a bullet identity',
        )
        const effect = arenaElementPacket([
            {
                op: 1,
                tar_id: independent,
                uniqueId: '9007199254740998',
                buff: {
                    cfg_id: tables.get('skillsub_ele_value').find((row) => row.elementId > 0).elementId,
                    attacker_id: hero(1).guid,
                    executor_id: independent,
                    creator_id: independent,
                    source_id: hero(1).guid,
                    begin_time: '0',
                },
            },
        ])
        f.call(1, 'BattleInfoReduce', { ...effect, base_time: String(stamp + 2n) })
        assert.equal(run().phase, 'loading')
        assert.equal(run().encounter.elements['9007199254740998'].tar_id, independent)
        const damage = {
            base_time: String(stamp + 3n),
            uint64_dic: [independent, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        }
        assert.throws(
            () => f.call(0, 'BattleInfoReduce', damage),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        consume(f.call(1, 'CreateSummon', request), 1)
        assert(models.every((model) => model.creates.get(independent) === 1 && model.success.size === 0))
        const conflict = structuredClone(request)
        conflict.summon_info.skill_track_id = '-8'
        assert.throws(
            () => f.call(1, 'CreateSummon', conflict),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        for (const who of [0, 1]) consume(f.call(who, 'MultiCampaignPlayerLoadFinish'), who)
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
        f.call(0, 'BattleInfoReduce', damage)
        assert.equal(run().encounter.damage_by_player[f.id(1)], '1')
        const npcRequest = {
            unit_id: enemy,
            op_time: String(stamp + 4n),
            summon_info: {
                config_id: run().encounter.entities[enemy].config_id,
                summon_type: 1,
                skill_id: [
                    ...pairs(tables.find('enemy', run().encounter.entities[enemy].config_id).skillList).values(),
                ][0],
                skill_track_id: '0',
                lv: 1,
                pos_x: 10,
                pos_y: 20,
                pos_z: 30,
            },
            verify_info: { battle_index: '9007199254740994', source_type: 1, source_id: '-1' },
            cli_ctr_data: {},
        }
        const beforeFailure = structuredClone(run()),
            beforePlayer = structuredClone(f.state(0)),
            originalPacket = f.game.packet
        models[0].pending.add(npcRequest.verify_info.battle_index)
        let wrote = false
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoObjAppearNtf' && args[0]?.agent_type === 7) {
                    wrote = Object.values(run().encounter.summons).filter((row) => !row.removed).length === 2
                    throw Error('injected-shared-summon-appear')
                }
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(0, 'CreateSummon', npcRequest), /injected-shared-summon-appear/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(wrote)
        assert.deepEqual(run(), beforeFailure)
        assert.deepEqual(f.state(0), beforePlayer, 'Server summon allocator must roll back with its appearance')
        const npcPackets = f.call(0, 'CreateSummon', npcRequest),
            npcId = decode(npcPackets.find((packet) => packet.id === id('SCProtoCreateSummon'))).unit_id
        consume(npcPackets, 0)
        assert.equal(BigInt(npcId) >> 56n, 17n)
        assert(((BigInt(npcId) >> 32n) & 0xffffffn) > 0x800000n)
        assert.equal(run().encounter.summons[npcId].personal, false)
        assert(models[0].control.has(npcId) && !models[1].control.has(npcId))
        f.call(1, 'ObjHatredIncSync', {
            inc: true,
            info: { id: independent, target_obj_ids: [enemy], player_obj_ids: [] },
        })
        assert.throws(
            () => f.call(0, 'RemoveSummon', { unit_id: independent, op_time: String(stamp + 5n) }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const removed = f.call(1, 'RemoveSummon', { unit_id: independent, op: 1, op_time: String(stamp + 5n) })
        consume(removed, 1)
        assert(models.every((model) => !model.actors.has(independent)))
        assert.equal(run().encounter.elements['9007199254740998'], undefined)
        assert.equal(f.state(1).combat.hatred.objects[independent], undefined)
        consume(f.call(1, 'CreateSummon', request), 1)
        assert(models.every((model) => !model.actors.has(independent)))
        const replay = f.call(1, 'MultiCampaignPlayerLoadFinish')
        consume(replay, 1)
        assert(!replay.some((packet) => packet.id === id('SCProtoCreateSummon')))
        assert(models[1].actors.has(npcId) && !models[1].control.has(npcId))
        assert.deepEqual(snapshots(), initial)
        for (const who of [0, 1]) {
            assert.deepEqual(f.state(who).combat.entities, privateNpcs[who])
            assert.equal(f.state(who).combat.summons?.[independent], undefined)
            assert.equal(f.state(who).combat.summons?.[npcId], undefined)
        }
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
