import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture, npcArenaFixture } from './npc-arena-501-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('NPC duel identifies unavailable challenges, missing presets and insufficient members before entry', (t) => {
    const f = npcArenaFixture('duel-formation-errors', 2)
    t.after(() => f.close())
    const enter = () => f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    assert.throws(() => f.call('KiboDuelGetGroup', { u32: 0xffffffff }), { code: ErrorCode.KiboDuelConfNotExist })
    f.call('KiboDuelGetGroup', { u32: f.duel.id })
    assert.throws(enter, { code: ErrorCode.KiboDuelCurGroupNotSet })
    f.prepare()
    const group = structuredClone(f.state().kiboDuelGroups[1])
    group.pet_guids[0] = { id: '0', is_trial: false }
    f.call('KiboDuelGroupChange', { type: 6, group })
    const before = f.state()
    assert.throws(enter, { code: ErrorCode.KiboDuelCurGroupPetNumNotEnough })
    assert.equal(f.state().multiCampaign, undefined)
    assert.deepEqual(f.state().world, before.world)
})

test('ordinary NPC duel publishes the selected permanent roster before the first hand', (t) => {
    const f = npcArenaFixture('duel-ordinary-aoi', 2)
    t.after(() => f.close())
    f.prepare()
    f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
    const frames = f.call('MultiCampaignPlayerLoaded')
    const appearances = f.decode(frames, 'SCProtoBatchObjAppearNtf')[0].obj
    const state = f.state()
    const roster = state.kiboDuelGroups[state.multiCampaign.formation_slot].pet_guids
    assert.ok(state.multiCampaign.formation_slot > 0)
    assert.ok(roster.every((p) => !p.is_trial))
    const guids = roster.map((p) => p.guid)
    const visible = new Set(appearances.map((p) => p.obj.cli_battle_data.pet_base_data?.source_pet_guid))
    assert.ok(guids.every((guid) => visible.has(guid)))
    const hand = f.decode(f.call('MultiCampaignPlayerLoadFinish'), 'SCProtoKiboDuelArenaCardInfoSync')
    assert.equal(hand.length, 1)
    assert.deepEqual(hand[0].pet_guids, guids)
})

test('current11064 gives arena pets AgentType.Pet while preserving roster identity and local NPC cleanup', () => {
    const f = npc501Fixture('duel-aoi-type-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        const packets = f.call('MultiCampaignPlayerLoaded'),
            appearances = f.decode(packets, 'SCProtoBatchObjAppearNtf').flatMap((p) => p.obj),
            run = f.state().combat.npcDuel,
            pets = appearances.filter((p) => p.obj.obj_type === 20),
            npc = appearances.find((p) => p.obj.obj_type === 23)
        assert.equal(pets.length, 16)
        const batches = f.decode(packets, 'SCProtoBatchControlOwnerChangeNtf')
        assert.equal(batches.length, 1)
        assert(!packets.some((p) => p.id === 11067))
        assert(packets.findIndex((p) => p.id === 11064) < packets.findIndex((p) => p.id === 11069))
        assert.deepEqual(
            batches[0].add_data.map(({ agent_uid, cli_data }) => [agent_uid, cli_data.uuid]),
            pets.map(({ agent_uid, obj }) => [agent_uid, obj.obj_data[0].cli_battle_data.unit_id]),
        )
        assert.deepEqual(batches[0].del_data, [])
        assert.equal(new Set(appearances.map((p) => p.agent_uid)).size, 17)
        const map = f.state().world.map_id
        assert.equal(map, f.state().multiCampaign.map_id)
        for (const { map_id, agent_uid, obj } of appearances) {
            assert.equal(map_id, map)
            assert.equal(obj.obj_index, 0)
            assert.equal(obj.obj_data.length, 1)
            assert.equal(obj.cli_battle_data.unit_id, agent_uid)
            assert.deepEqual(obj.cli_battle_data, obj.obj_data[0].cli_battle_data)
            assert.ok(obj.cli_battle_data.fobj_base_data.move_info.pos)
        }
        for (const pet of pets) {
            const actor = run.actors[pet.obj.obj_data[0].cli_battle_data.unit_id]
            assert(actor)
            assert.equal(pet.agent_type, 5)
            assert.equal(pet.lv, actor.level)
            assert.equal(pet.obj.obj_data[0].cli_battle_data.pet_base_data.source_pet_guid, actor.source_guid)
            assert.equal(pet.obj.obj_data[0].cli_battle_data.fobj_base_data.hp, actor.max_hp)
        }
        assert.equal(npc.agent_type, 7, 'local NPC removal compatibility is separate from pet metadata')
        assert.equal(f.decode(f.call('MultiCampaignPlayerLoaded'), 'SCProtoBatchObjAppearNtf').length, 0)
    } finally {
        f.close()
    }
})
