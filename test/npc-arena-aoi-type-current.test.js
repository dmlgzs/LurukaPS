import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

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
