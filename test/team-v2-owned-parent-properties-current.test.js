import test from 'node:test'
import assert from 'node:assert/strict'
import { sharedSceneFixture } from './team-v2-shared-scene-fixture.js'
import { protocol, tables } from './team-v2-target-change-fixture.js'
import { currentMapFormation, currentMapPet } from '../src/current-map-member.js'
import { currentModuleProperties } from '../src/current-owned-properties.js'
import { heroBattleConfig, pairs } from '../src/battle.js'
import { ErrorCode } from '../src/error-codes.js'

test('current hero and bound-pet modules seed independent properties with accumulated run-scoped dynamic changes', () => {
    const f = sharedSceneFixture({
            prepare(fixture) {
                // Explicit GM qualification before admission,not a story replay
                // or a pet inserted into an already bound shared scene.
                const b64 = (value) => Buffer.from(String(value)).toString('base64')
                fixture.call(1, 'GMCommand', { command: b64('give'), args: [5, 500001, 1].map(b64) })
                const hero = currentMapFormation(fixture.state(1)).control,
                    pet = fixture.state(1).pets.find((row) => row.config_id === 500001)
                fixture.call(1, 'WearPet', { hero_guid: hero.guid, pet_guid: pet.guid })
            },
        }),
        run = () => f.runs.read(f.room().run_id),
        formation = currentMapFormation(f.state(1)),
        hero = formation.control,
        pet = currentMapPet(
            f.state(1),
            formation.slots.find((row) => row.hero_id === hero.guid),
        ),
        skill = pairs(heroBattleConfig(tables, hero).skillList).get(4),
        stamp = BigInt(f.now()) * 1000n + 20n,
        guid = (index) => ((17n << 56n) | (BigInt(index) << 32n) | BigInt(f.id(1))).toString(),
        row = (index) => run().encounter.summons[guid(index)],
        properties = (who, uuid, attributes, offset) =>
            f.call(who, 'BattleInfoReduce', {
                base_time: String(stamp + BigInt(offset)),
                battle_info: [{ attr_change: { uuid, attrButeInfos: attributes } }],
            }),
        create = (parent, index) =>
            f.call(1, 'CreateSummon', {
                unit_id: parent,
                op_time: String(stamp + BigInt(index + 10)),
                summon_info: { unit_id: guid(index), summon_type: 3, skill_id: skill },
                verify_info: { battle_index: String(900 + index), source_type: 1, source_id: '-1' },
            })
    try {
        // Direct current source vectors: per-item float/scale,ExtAttributeAdd,
        // HP external-base truncation,hero skip7 and skill_entry mainAttr.
        const info = {
                modules: [
                    {
                        module_type: 0,
                        sub_modules: [
                            {
                                sub_module_id: 0,
                                attrs: {
                                    attrs: [
                                        { attr_id: 5, attr_val: '100005' },
                                        { attr_id: 1005, attr_val: '2500' },
                                        { attr_id: 2005, attr_val: '7' },
                                    ],
                                },
                                skills: { skills: [{ skill_id: 1001, skill_lv: 1 }] },
                            },
                        ],
                    },
                    {
                        module_type: 7,
                        sub_modules: [{ sub_module_id: 0, attrs: { attrs: [{ attr_id: 5, attr_val: '20000' }] } }],
                    },
                ],
            },
            heroProps = currentModuleProperties(tables, info),
            petProps = currentModuleProperties(tables, info, true),
            component = (rows, id, type) =>
                rows.find((row) => row.attrId === id).attr_values.find((row) => row.attr_type === type).value
        assert.equal(component(heroProps, 5, 0), 10)
        assert.equal(component(heroProps, 5, 2), 0.25)
        assert.equal(component(heroProps, 5, 1), 7)
        assert.equal(component(heroProps, 1, 1), 40, 'Hero skill entry1001/lv1 adds attack40')
        assert.equal(component(petProps, 5, 0), 12, 'Pet modules do not skip module7')
        assert.equal(component(petProps, 1, 1), 0, 'Pet attribute packing does not include skill mainAttr')
        const midpoint = (1n << 61n) + (1n << 37n) + 1n,
            wide = currentModuleProperties(tables, {
                modules: [
                    {
                        module_type: 0,
                        sub_modules: [{ attrs: { attrs: [{ attr_id: 4, attr_val: String(midpoint) }] } }],
                    },
                ],
            })
        assert.equal(component(wide, 4, 0), 2 ** 61 + 2 ** 38, 'int64 to float must not double-round through Number')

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
        const assets = structuredClone({ player: f.state(1).player, pets: f.state(1).pets })
        properties(1, hero.guid, [{ attrId: 5, attr_values: [{ attr_type: 3, value: 10 }] }], 1)
        // A different property report must not erase the previous HP delta.
        properties(1, hero.guid, [{ attrId: 1, attr_values: [{ attr_type: 4, value: 3 }] }], 2)
        properties(1, hero.guid, [{ attrId: 5, attr_values: [{ attr_type: 6, value: 500 }] }], 3)
        assert.throws(
            () => properties(0, hero.guid, [{ attrId: 5, attr_values: [{ attr_type: 3, value: 999 }] }], 4),
            (error) => error.code === ErrorCode.InvalidArgument,
        )
        const packets = create(hero.guid, 1),
            child = row(1),
            hp = child.reported_attributes.find((entry) => entry.attrId === 5),
            base = hp.attr_values.find((entry) => entry.attr_type === 0).value
        assert.equal(child.vitals.hp, base)
        assert.equal(child.vitals.max_hp, 500)
        assert.equal(hp.attr_values.find((entry) => entry.attr_type === 3).value, 10)
        assert.equal(child.property_force_modes[5], true)
        const appearance = packets.find((packet) => packet.id === protocol.byName.get('SCProtoObjAppearNtf').id),
            peer = protocol.decode(protocol.byId.get(appearance.id).rsp, appearance.payload).obj.obj_data[0]
                .cli_battle_data
        assert.equal(peer.fobj_base_data.hp, base)
        properties(1, hero.guid, [{ attrId: 5, attr_values: [{ attr_type: 6, value: -100000 }] }], 5)
        create(hero.guid, 1)
        assert.equal(row(1).vitals.max_hp, 500, 'Retry must retain creation-time dynamic source')
        create(hero.guid, 2)
        assert.equal(row(2).vitals.max_hp, base + 10, 'Cancellation restores static plus accumulated dynamics')
        properties(1, pet.guid, [{ attrId: 5, attr_values: [{ attr_type: 3, value: 20 }] }], 6)
        create(pet.guid, 3)
        const petHp = row(3).reported_attributes.find((entry) => entry.attrId === 5),
            petBase = petHp.attr_values.find((entry) => entry.attr_type === 0).value
        assert.equal(row(3).vitals.parent_id, pet.guid)
        assert.equal(row(3).vitals.hp, petBase + 21, 'baseValue includes the static extra inherited from its hero')
        assert.equal(
            petHp.attr_values.find((entry) => entry.attr_type === 1).value,
            21,
            'Current HP inheritance goes to unscaled extraHP2005,not210000',
        )
        assert.equal(row(3).vitals.max_hp, petBase + 21 + 20)
        assert.deepEqual({ player: f.state(1).player, pets: f.state(1).pets }, assets)
        assert.equal(f.teams.backend, null)
    } finally {
        f.close()
    }
})
