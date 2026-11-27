import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroBattleConfig, pairs } from '../src/battle.js'

test('independent creation clones the canonical parent properties but initializes HP from its static base', () => {
    const f = sharedSceneFixture(),
        run = () => f.runs.read(f.room().run_id),
        hero = currentMapFormation(f.state(1)).control,
        enemy = ((3n << 56n) | BigInt(f.compiled.stages[1].row.id)).toString(),
        stamp = BigInt(f.now()) * 1000n + 20n,
        skill = pairs(heroBattleConfig(tables, hero).skillList).get(4),
        id = (name) => protocol.byName.get(name).id,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        row = (uuid) => run().encounter.summons[uuid],
        hit = (uuid, index) => ({
            base_time: String(stamp + BigInt(index)),
            uint64_dic: [enemy, uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -3, dmg_inc_id: index } }],
        }),
        force = (uuid, value, index) =>
            f.call(1, 'BattleInfoReduce', {
                base_time: String(stamp + BigInt(index)),
                battle_info: [
                    { attr_change: { uuid, attrButeInfos: [{ attrId: 5, attr_values: [{ attr_type: 6, value }] }] } },
                ],
            }),
        child = ((17n << 56n) | (1n << 32n) | BigInt(f.id(1))).toString()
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
        const parentPackets = f.call(1, 'CreateSummon', {
                unit_id: hero.guid,
                op_time: String(stamp),
                summon_info: {
                    config_id: run().encounter.entities[enemy].config_id,
                    summon_type: 1,
                    lv: 1,
                    skill_id: skill,
                    attrButeInfos: [
                        {
                            attrId: 5,
                            attr_values: [
                                { attr_type: 0, value: 200 },
                                { attr_type: 1, value: 10 },
                                { attr_type: 2, value: 0.25 },
                                { attr_type: 3, value: 2 },
                                { attr_type: 4, value: 2 },
                                { attr_type: 5, value: 0.5 },
                                { attr_type: 3, attr_tag: 99, value: 10000 },
                                { attr_type: 6, value: 0 },
                            ],
                        },
                    ],
                },
                verify_info: { battle_index: '501', source_type: 1, source_id: '-1' },
            }),
            parent = decode(parentPackets.find((packet) => packet.id === id('SCProtoCreateSummon'))).unit_id
        assert.equal(row(parent).vitals.hp, 395)
        f.call(1, 'BattleInfoReduce', hit(parent, 1))
        force(parent, 500, 2)
        assert.equal(row(parent).vitals.hp, 392)
        const parentBefore = structuredClone(row(parent)),
            request = {
                unit_id: parent,
                op_time: String(stamp + 3n),
                summon_info: {
                    unit_id: child,
                    summon_type: 3,
                    config_id: 0,
                    skill_id: skill,
                    // RemoteIndependent ignores these fields;they cannot
                    // replace its parent's current cloned numerical source.
                    attrButeInfos: [{ attrId: 5, attr_values: [{ attr_type: 0, value: 9000 }] }],
                },
                verify_info: { battle_index: '502', source_type: 1, source_id: '-1' },
            },
            packets = f.call(1, 'CreateSummon', request)
        assert.equal(row(child).vitals.hp, 260)
        assert.equal(row(child).vitals.max_hp, 500)
        assert.equal(row(child).vitals.source, 'current-parent-property-clone')
        assert.equal(row(child).vitals.parent_id, parent)
        assert.deepEqual(row(child).reported_attributes, parentBefore.reported_attributes)
        assert.deepEqual(row(parent), parentBefore)
        const peer = decode(packets.find((packet) => packet.id === id('SCProtoObjAppearNtf'))).obj.obj_data[0]
            .cli_battle_data
        assert.equal(peer.fobj_base_data.hp, 260)
        assert.equal(peer.summon_base_data.top_unit_id, parent)
        force(parent, 1000, 4)
        assert.equal(row(child).vitals.max_hp, 500, 'Cloning must not retain a live reference to its parent')
        f.call(1, 'CreateSummon', request)
        assert.equal(row(child).vitals.max_hp, 500, 'A creation retry must not clone a later parent state')
        force(child, -100000, 5)
        assert.equal(row(child).vitals.max_hp, 395)
        assert.equal(row(child).vitals.hp, 260)
        const damage = hit(child, 6)
        f.call(1, 'BattleInfoReduce', damage)
        f.call(1, 'BattleInfoReduce', damage)
        assert.equal(row(child).vitals.hp, 257)
        assert.equal(row(parent).vitals.hp, 392)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
