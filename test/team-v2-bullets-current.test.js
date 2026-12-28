import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'

test('current shared bullets keep exact owners through create,post-caster-death action and one scoped rebound confirmation', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        catalogue = currentBulletCatalogue(tables),
        config = [...catalogue.values()].find((row) => row.canBeRebound),
        skillId = pairs(heroBattleConfig(tables, hero(1)).skillList).get(4),
        stamp = BigInt(f.now()) * 1000n + 20n,
        ownUid = '9007199254740993',
        npcUid = '9007199254740994',
        foreignUid = '9007199254740995',
        lateUid = '9007199254740996',
        id = (name) => protocol.byName.get(name).id,
        pick = (packets, name) => packets.filter((packet) => packet.id === id(name)),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        create = (unit, uid) => ({
            unit_id: unit,
            op_time: String(stamp),
            bullet_info: [
                {
                    bullet_id: uid,
                    config_id: config.id,
                    skill_id: skillId,
                    creator_id: unit,
                    target_id: unit === enemy ? hero(1).guid : enemy,
                    pos_x: 120,
                    pos_y: 30,
                    pos_z: -400,
                    dir_x: 0,
                    dir_y: 10000,
                    dir_z: 0,
                    verify_info: { source_type: 1, source_id: '-7', op_time: String(stamp) },
                },
            ],
        }),
        action = (unit, uid, type, offset = 1n) => ({
            op_time: String(stamp + offset),
            action_info: [
                {
                    unit_id: unit,
                    bullet_id: uid,
                    action_type: type,
                    action_id: 0,
                    target_id: hero(1).guid,
                    pos: { x: 120, y: 30, z: -400 },
                    dir: { y: 10000 },
                },
            ],
        }),
        assets = (who) => {
            const state = f.state(who)
            return structuredClone({ attrs: state.player.attr_infos, items: state.player.sbag_infos, pets: state.pets })
        }
    try {
        assert.equal(catalogue.size, 5229)
        assert(config)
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
        // Current resource selection qualifies the transmitted DTO,not a claim
        // that Unity naturally emitted this bullet from this hero program.
        const ownCreate = create(hero(1).guid, ownUid),
            peerBefore = structuredClone(f.state(0)),
            sent = pick(f.call(1, 'CreateBullet', ownCreate), 'CSProtoCreateBulletSync')
        assert.equal(sent.length, 1)
        assert.equal(sent[0].recipient, f.id(0))
        assert.deepEqual(decode(sent[0]), ownCreate)
        assert.deepEqual(f.state(0), peerBefore)
        assert.equal(run().encounter.bullets[ownUid].owner_id, f.id(1))
        assert.equal(f.state(1).combat.bullets[ownUid].unit_id, hero(1).guid)
        assert.equal(pick(f.call(1, 'CreateBullet', ownCreate), 'CSProtoCreateBulletSync').length, 0)
        assert.throws(
            () => f.call(0, 'CreateBullet', ownCreate),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const conflict = structuredClone(ownCreate)
        conflict.bullet_info[0].pos_x++
        assert.throws(
            () => f.call(1, 'CreateBullet', conflict),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        const ownAction = action(hero(1).guid, ownUid, 2)
        assert.equal(pick(f.call(1, 'BulletActionChange', ownAction), 'CSProtoBulletActionChangeSync').length, 1)
        assert.equal(pick(f.call(1, 'BulletActionChange', ownAction), 'CSProtoBulletActionChangeSync').length, 0)
        const changedPose = structuredClone(ownAction)
        changedPose.action_info[0].pos.x++
        assert.equal(
            pick(f.call(1, 'BulletActionChange', changedPose), 'CSProtoBulletActionChangeSync').length,
            1,
            'Distinct poses in one millisecond are not conflicting retries',
        )
        assert.throws(
            () => f.call(0, 'BulletActionChange', ownAction),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const privateNpcBullets = structuredClone(f.state(0).combat.bullets),
            npcCreate = create(enemy, npcUid)
        assert.throws(
            () => f.call(1, 'CreateBullet', npcCreate),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.equal(pick(f.call(0, 'CreateBullet', npcCreate), 'CSProtoCreateBulletSync')[0].recipient, f.id(1))
        assert.deepEqual(f.state(0).combat.bullets, privateNpcBullets)
        const element = tables.get('skillsub_ele_value').find((row) => row.elementId > 0).elementId,
            fromBullet = arenaElementPacket([
                {
                    op: 1,
                    tar_id: enemy,
                    uniqueId: '9007199254740997',
                    buff: {
                        cfg_id: element,
                        attacker_id: hero(1).guid,
                        executor_id: enemy,
                        source_id: ownUid,
                        creator_id: ownUid,
                        bullet_config_id: config.id,
                        begin_time: '0',
                        layer: 1,
                    },
                    verify_info: { source_type: 2, source_id: '-7', op_time: '0' },
                },
            ])
        f.call(0, 'BattleInfoReduce', { ...fromBullet, base_time: String(stamp + 1n) })
        assert.equal(run().encounter.elements['9007199254740997'].buff.creator_id, ownUid)
        f.call(0, 'BattleInfoReduce', {
            base_time: String(stamp + 1n),
            uint64_dic: [ownUid, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        })
        assert.equal(
            run().encounter.damage_by_player[f.id(1)],
            '1',
            'A player projectile credits its real owner,not the NPC simulator',
        )
        const wave = Object.keys(run().encounter.entities).filter(
            (guid) => Number(BigInt(guid) & 0xffffffffn) === f.compiled.stages[1].row.id,
        )
        f.call(0, 'BattleInfoReduce', {
            base_time: String(stamp + 2n),
            uint64_dic: [hero(1).guid, ...wave],
            battle_info: wave.map((guid, index) => ({
                hurt_info: { from_id: '1', tar_id: String(index + 2), hp_change: -0x7fffffff, dmg_inc_id: index + 20 },
            })),
        })
        assert.equal(run().encounter.entities[enemy].hp, 0)
        assert.notEqual(run().encounter.control.object_id, f.compiled.stages[1].row.id)
        assert.equal(run().encounter.control_history[f.compiled.stages[1].row.id].player_id, f.id(0))
        const lateCreate = create(enemy, lateUid)
        lateCreate.op_time = String(stamp + 3n)
        assert.throws(
            () => f.call(1, 'CreateBullet', lateCreate),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.equal(
            pick(f.call(0, 'CreateBullet', lateCreate), 'CSProtoCreateBulletSync').length,
            1,
            'HP is flushed before SendCreate,so an issued previous-wave controller may report a late bullet',
        )
        assert.equal(run().encounter.entities[enemy].hp, 0, 'A late bullet must not revive its caster')
        const npcAction = action(enemy, npcUid, 2, 3n),
            changed = pick(f.call(0, 'BulletActionChange', npcAction), 'CSProtoBulletActionChangeSync')
        assert.equal(changed.length, 1, 'The original owner can still update a projectile after its caster died')
        assert.deepEqual(decode(changed[0]), npcAction)
        // Independent stale private cache qualification: it must never become
        // a source for a shared request,even with the same map and an existing owner.
        f.store.transact(f.id(0), 0, (state) => {
            state.combat.bullets[foreignUid] = {
                unit_id: enemy,
                info: { bullet_id: foreignUid, config_id: config.id },
                updated_at: f.now(),
            }
        })
        const rebound = { target_id: npcUid, cast_id: hero(1).guid, skill_id: skillId, op_time: String(stamp + 4n) }
        assert.throws(
            () => f.call(1, 'CSReboundBulletReq', { ...rebound, target_id: foreignUid }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        const beforeAssets = [assets(0), assets(1)],
            routed = pick(f.call(1, 'CSReboundBulletReq', rebound), 'SCReboundBulletRsp')
        assert.equal(routed.length, 1)
        assert.equal(routed[0].recipient, f.id(0))
        assert.deepEqual(decode(routed[0]), rebound)
        assert.equal(pick(f.call(1, 'CSReboundBulletReq', rebound), 'SCReboundBulletRsp').length, 0)
        f.call(0, 'BulletActionChange', action(enemy, npcUid, 3, 5n))
        assert.equal(run().encounter.bullets[npcUid].removed, true)
        assert.equal(run().encounter.bullets[npcUid].info, undefined)
        const confirmation = { ...rebound, op_time: String(stamp + 6n), result: 1 },
            beforeFailure = structuredClone(run()),
            originalPacket = f.game.packet
        let wrote = false
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCReboundBulletNtfRsp') {
                    wrote = run().encounter.bullets[npcUid].rebound.status === 'confirmed'
                    throw Error('injected-shared-rebound-output')
                }
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(0, 'CSReboundBulletNtfReq', confirmation), /injected-shared-rebound-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(wrote)
        assert.deepEqual(run(), beforeFailure)
        const completed = pick(f.call(0, 'CSReboundBulletNtfReq', confirmation), 'SCReboundBulletNtfRsp')
        assert.equal(completed.length, 1)
        assert.equal(completed[0].recipient, f.id(1))
        assert.deepEqual(decode(completed[0]), confirmation)
        assert.equal(run().encounter.bullets[npcUid].rebounded, true)
        assert.equal(pick(f.call(0, 'CSReboundBulletNtfReq', confirmation), 'SCReboundBulletNtfRsp').length, 0)
        assert.throws(
            () => f.call(0, 'CSReboundBulletNtfReq', { ...confirmation, result: 0 }),
            (error) => error.code === ErrorCode.InvalidTarget,
        )
        assert.deepEqual([assets(0), assets(1)], beforeAssets)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
