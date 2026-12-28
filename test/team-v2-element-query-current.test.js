import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'
import { ErrorCode } from '../src/error-codes.js'

test('current shared element query reads the actual owner and canonical NPC without executing remote roots', () => {
    const f = sharedSceneFixture(),
        runs = f.runs,
        run = () => runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control.guid,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        config = tables.get('skillsub_ele_value').find((row) => row.elementId > 0).elementId,
        stamp = String(f.now() * 1000 + 1),
        peerUid = '9007199254740993',
        npcUid = '9007199254740994',
        packetId = protocol.byName.get('SCProtoBattleInfoReduceNtf').id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        receivedElements = (packet) => {
            const value = decode(packet),
                lookup = (id) => (String(id ?? '0') === '0' ? '0' : value.uint64_dic[Number(id) - 1])
            // Current06000693 receives beginTime as base+offset. The request
            // decoder uses base-offset and must not decode this server packet.
            return value.battle_info.map(({ element_info: row }) => ({
                ...row,
                tar_id: lookup(row.tar_id),
                uniqueId: lookup(row.uniqueId),
                buff: {
                    ...row.buff,
                    cfg_id: Number(lookup(row.buff.cfg_id)),
                    ...Object.fromEntries(
                        ['attacker_id', 'executor_id', 'source_id', 'creator_id'].map((key) => [
                            key,
                            lookup(row.buff[key]),
                        ]),
                    ),
                    begin_time: (BigInt(value.base_time) + BigInt(row.buff.begin_time)).toString(),
                },
            }))
        },
        query = (targets = [hero(1), enemy]) =>
            f
                .call(0, 'RequestHeroElement', { u64s: targets })
                .filter((packet) => packet.id === packetId)
                .flatMap(receivedElements),
        report = (who, target, uid, op = 1) => {
            const packet = arenaElementPacket([
                {
                    op,
                    tar_id: target,
                    uniqueId: uid,
                    buff: {
                        cfg_id: config,
                        attacker_id: hero(1),
                        executor_id: target,
                        source_id: hero(1),
                        creator_id: hero(1),
                        begin_time: '0',
                        layer: 2,
                    },
                    verify_info: { source_type: 2, source_id: '-7', op_time: '0' },
                },
            ])
            // Client reports encode times as base-minus-offset. The shared
            // packet helper above only compresses GUIDs,so set the real base.
            return f.call(who, 'BattleInfoReduce', { ...packet, base_time: stamp })
        }
    try {
        for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
        f.call(0, 'WorldObjInteract', {
            objs: [
                {
                    obj: {
                        obj_id: f.compiled.stages[0].row.id,
                        complete: true,
                        state_data: { step: 1, complete: true },
                    },
                },
            ],
        })
        // These are accepted current wire reports,not a claim that Unity ran
        // the element's authored formula or that its duration was simulated.
        report(1, hero(1), peerUid)
        report(0, enemy, npcUid)
        const beforePeer = structuredClone(f.state(1)),
            beforeCanonical = structuredClone(run()),
            beforePrivateNpcs = structuredClone(f.state(0).combat.entities),
            elements = query()
        assert.deepEqual(new Set(elements.map((row) => row.uniqueId)), new Set([peerUid, npcUid]))
        for (const row of elements) {
            assert.equal(row.op, 1, 'A remote query must not turn a snapshot into local op10 execution')
            assert.equal(row.buff.cfg_id, config)
            assert.equal(row.buff.attacker_id, hero(1))
            assert.equal(row.buff.executor_id, row.tar_id)
            assert.equal(row.buff.begin_time, stamp)
            assert.equal(row.buff.layer, 2)
            assert.equal(row.verify_info.source_id, '-7')
        }
        assert.deepEqual(f.state(1), beforePeer, 'A peer query must not allocate or rewrite its grade roots')
        assert.deepEqual(run(), beforeCanonical, 'A query must not alter canonical enemies or elements')
        assert.deepEqual(f.state(0).combat.entities, beforePrivateNpcs)
        assert(!Object.values(f.state(0).combat.elements).some((row) => row.tar_id === hero(1)))
        assert.throws(
            () => query(['72057594037999999']),
            (error) => error.code === ErrorCode.InvalidArgument,
            'Matching a GUID kind is insufficient without current run/formation admission',
        )
        report(1, hero(1), peerUid, 2)
        assert.deepEqual(
            query().map((row) => row.uniqueId),
            [npcUid],
            'A deleted owner effect must not reappear',
        )
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
