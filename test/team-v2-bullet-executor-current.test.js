import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { currentBulletCatalogue } from '../src/current-bullet-catalogue.js'
import { arenaElementPacket } from '../src/npc-kibo-controls.js'
import { ErrorCode } from '../src/error-codes.js'

test('current bullet executor effects and incremental properties stay canonical through relay,rollback and deletion', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = (who) => currentMapFormation(f.state(who)).control.guid,
        bullet = '9007199254740993',
        effect = '9007199254740994',
        remoteEffect = '9007199254740995',
        config = currentBulletCatalogue(tables).values().next().value,
        elementId = tables.get('skillsub_ele_value').find((row) => row.elementId > 0).elementId,
        properties = tables.get('battle_info').filter((row) => row.attrVal > 0),
        propA = properties[0].attrVal,
        propB = properties[1].attrVal,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        stamp = BigInt(f.now()) * 1000n + 20n,
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        reports = (packets) => packets.filter((packet) => packet.id === id('SCProtoBattleInfoReduceNtf')),
        element = (op, layer = 1, offset = 0n) => {
            const packet = arenaElementPacket([
                {
                    op,
                    tar_id: bullet,
                    uniqueId: op === 10 ? remoteEffect : effect,
                    buff: {
                        ...(op === 1 || op === 10 ? { cfg_id: elementId } : {}),
                        attacker_id: op === 10 ? hero(0) : hero(1),
                        executor_id: bullet,
                        source_id: hero(1),
                        creator_id: hero(1),
                        layer,
                        ...(op === 1 ? { begin_time: '0' } : op === 10 ? { begin_time: String(stamp + offset) } : {}),
                    },
                    verify_info: { source_type: 2, source_id: '-7', op_time: '0' },
                },
            ])
            return { ...packet, base_time: String(stamp + offset) }
        },
        attributes = (target, values, offset = 1n) => ({
            base_time: String(stamp + offset),
            battle_info: [{ attr_change: { uuid: target, attrButeInfos: values } }],
        }),
        sourceState = () => run().encounter.bullets[bullet],
        propValue = (rows, attrId, type, tag = 0) =>
            rows
                .find((row) => row.attrId === attrId)
                ?.attr_values.find((value) => value.attr_type === type && value.attr_tag === tag)?.value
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
        f.call(1, 'CreateBullet', {
            unit_id: hero(1),
            op_time: String(stamp),
            bullet_info: [{ bullet_id: bullet, config_id: config.id, creator_id: hero(1) }],
        })
        const peerBefore = structuredClone(f.state(0)),
            privateNpcs = structuredClone(f.state(1).combat.entities),
            ownerAssets = structuredClone(f.state(1).player)
        const added = reports(f.call(1, 'BattleInfoReduce', element(1)))
        assert.equal(added.length, 1)
        assert.equal(added[0].recipient, f.id(0))
        assert.equal(run().encounter.elements[effect].tar_id, bullet)
        assert(!Object.values(f.state(1).combat.elements).some((row) => row.tar_id === bullet))
        const update = [
            {
                attrId: propA,
                attr_values: [
                    { attr_type: 0, attr_tag: 99, value: 10 },
                    { attr_type: 3, attr_tag: 11, value: 1.25 },
                    { attr_type: 3, attr_tag: 12, value: 2.5 },
                ],
            },
        ]
        const propertyFrames = reports(f.call(1, 'BattleInfoReduce', attributes(bullet, update)))
        assert.equal(propertyFrames.length, 1)
        assert.equal(decode(propertyFrames[0]).battle_info[0].attr_change.uuid, bullet)
        f.call(
            1,
            'BattleInfoReduce',
            attributes(
                bullet,
                [
                    { attrId: propA, attr_values: [{ attr_type: 3, attr_tag: 11, value: 4.5 }] },
                    { attrId: propB, attr_values: [{ attr_type: 1, value: 6 }] },
                ],
                2n,
            ),
        )
        const stored = sourceState().reported_attributes
        assert.equal(propValue(stored, propA, 0), 10, 'Static component ignores its irrelevant wire tag')
        assert.equal(propValue(stored, propA, 3, 11), 4.5)
        assert.equal(propValue(stored, propA, 3, 12), 2.5, 'One tagged delta must not erase another tag')
        assert.equal(propValue(stored, propB, 1), 6)
        let unlisted = 1
        const listed = new Set(properties.map((row) => row.attrVal))
        while (listed.has(unlisted)) unlisted++
        f.call(
            1,
            'BattleInfoReduce',
            attributes(bullet, [{ attrId: unlisted, attr_values: [{ attr_type: 6, value: 1 }] }], 2n),
        )
        assert.equal(
            propValue(sourceState().reported_attributes, unlisted, 6),
            1,
            'Current SetPropertyId has a missing-table fallback;raw synchronization must not add a stricter gate',
        )
        assert.equal(f.state(1).combat.entities[bullet], undefined)
        assert.deepEqual(f.state(1).combat.entities, privateNpcs)
        f.call(0, 'BattleInfoReduce', attributes(enemy, update))
        f.call(
            0,
            'BattleInfoReduce',
            attributes(enemy, [{ attrId: propA, attr_values: [{ attr_type: 3, attr_tag: 11, value: 9 }] }], 2n),
        )
        assert.equal(
            propValue(run().encounter.entities[enemy].reported_attributes, propA, 3, 12),
            2.5,
            'NPCs use the same current incremental cache semantics',
        )
        assert.throws(
            () => f.call(0, 'BattleInfoReduce', element(3)),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        const remote = element(10, 1, 3n),
            beforeOffline = structuredClone(run())
        f.sessions[1].entered = false
        try {
            assert.throws(
                () => f.call(0, 'BattleInfoReduce', remote),
                (error) => error.code === ErrorCode.TeamTargetChanged,
            )
        } finally {
            f.sessions[1].entered = true
        }
        assert.deepEqual(run(), beforeOffline)
        const relayed = reports(f.call(0, 'BattleInfoReduce', remote))
        assert.equal(relayed.length, 1)
        assert.equal(relayed[0].recipient, f.id(1), 'Remote command must reach the real bullet controller')
        assert.equal(reports(f.call(0, 'BattleInfoReduce', remote)).length, 0)
        const beforeFailure = structuredClone(run()),
            beforeOwnerFailure = structuredClone(f.state(1)),
            originalPacket = f.game.packet
        let wrote = false
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'SCProtoBattleInfoReduceNtf') {
                    wrote = run().encounter.elements[effect].buff.layer === 7
                    throw Error('injected-bullet-executor-output')
                }
                return originalPacket.call(this, name, ...args)
            }
            assert.throws(() => f.call(1, 'BattleInfoReduce', element(3, 7, 4n)), /injected-bullet-executor-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(wrote)
        assert.deepEqual(run(), beforeFailure)
        assert.deepEqual(f.state(1), beforeOwnerFailure)
        f.call(1, 'BattleInfoReduce', element(3, 7, 4n))
        assert.equal(run().encounter.elements[effect].buff.layer, 7)
        assert.equal(run().encounter.elements[effect].buff.cfg_id, elementId)
        f.call(1, 'BulletActionChange', {
            op_time: String(stamp + 5n),
            action_info: [{ unit_id: hero(1), bullet_id: bullet, action_type: 3 }],
        })
        assert.equal(run().encounter.elements[effect], undefined)
        assert.equal(sourceState().reported_attributes, undefined)
        assert.equal(sourceState().removed, true)
        assert.equal(reports(f.call(1, 'BattleInfoReduce', element(1, 1, 6n))).length, 0)
        assert.equal(reports(f.call(1, 'BattleInfoReduce', attributes(bullet, update, 6n))).length, 0)
        assert.equal(run().encounter.elements[effect], undefined)
        assert.deepEqual(f.state(1).player, ownerAssets)
        // Before this account's actual NPC property reports,the other player's
        // bullet-only messages did not touch its private profile or entities.
        assert.deepEqual(peerBefore.player, f.state(0).player)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
