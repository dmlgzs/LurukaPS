import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('arena appearance uses only the equipped instance skin, including after a rematch', () => {
    const f = npcArenaFixture('arena-equipped-1003', 1003)
    try {
        f.prepare()
        const skin = f.tables.find('pet_skin', 200001)
        f.call('GMCommands', {
            cmds: [`give 5 ${skin.kiboId} 2`, `give 37 ${skin.id} 1`].map((command) => ({
                command: Buffer.from(command).toString('base64'),
            })),
        })
        const pair = f.state().pets.filter((p) => p.config_id === skin.kiboId)
        assert.equal(pair.length, 2)
        const group = structuredClone(f.state().kiboDuelGroups[0])
        group.pet_guids[4] = { id: pair[0].guid, is_trial: false }
        group.pet_guids[5] = { id: pair[1].guid, is_trial: false }
        f.call('KiboDuelGroupChange', { type: 6, group })
        const wear = (skin_id) => f.call('WearPetSkin', { pet_guid: pair[1].guid, skin_id })
        wear(skin.id)
        const load = (expected) => {
            const packets = f.call('MultiCampaignPlayerLoaded')
            const pets = f
                .decode(packets, 'SCProtoBatchObjAppearNtf')
                .flatMap((p) => p.obj)
                .filter((o) => o.obj.obj_type === 20)
                .map((o) => o.obj.obj_data[0].cli_battle_data.pet_base_data)
            assert.equal(pets.length, 16)
            assert(pets.some((row) => row.source_pet_guid === pair[0].guid))
            assert(pets.some((row) => row.source_pet_guid === pair[1].guid))
            for (const row of pets) assert.equal(row.skin_id, row.source_pet_guid === pair[1].guid ? expected : 0)
        }
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        load(skin.id)
        f.call('MultiCampaignPlayerLoadFinish')
        f.call('KiboDuelSurrender')
        f.call('MultiCampaignRestart')
        load(skin.id)
        f.call('MultiCampaignQuit')
        wear(0)
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        load(0)
    } finally {
        f.close()
    }
})

test('1003 keeps arena sources consistent from 11801 to 11700, spawn, hand and first pick', () => {
    const f = npcArenaFixture('arena-sources-1003', 1003)
    const source = (slot) => ((20n << 56n) | BigInt(slot)).toString()
    try {
        f.prepare()
        const group = f.state().kiboDuelGroups[0]
        const owned = group.pet_guids[4].id
        f.store.transact(f.session.id, 0, (s) => {
            const pet = s.pets.find((p) => p.guid === owned)
            assert(f.tables.find('pet', pet.config_id).petColorParam.includes('1001#'))
            pet.special = 4
            pet.colorful = 1001
        })
        const start = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        const attr = f.decode(start, 'SCProtoKiboDuelSingleInfoSync')[0].attr
        // Official 20261211220900 lines 133,171,174,190,217. The first
        // four are trial pets; permanent slots use the actual bag identity.
        const self = group.pet_guids.map((p, i) => (p.is_trial ? source(i + 1) : p.id))
        assert.deepEqual(
            attr.infos.map((p) => p.pet_guid.guid),
            self,
        )
        assert.deepEqual(
            attr.infos.map((p) => p.pet_guid.id),
            self,
        )
        assert.equal(attr.infos[4].colorful, 1001)
        assert.equal(attr.infos[4].special, 4)
        assert.equal(f.decode(start, 'CSProtoKiboDuelAttrInfoSync')[0].infos[0].pet_guid.id, '10031')
        assert.equal(f.decode(start, 'SCProtoKiboDuelArenaCardInfoSync').length, 0)
        const loaded = f.call('MultiCampaignPlayerLoaded')
        const players = f.decode(loaded, 'SCProtoKiboDuelPVPAllInfoSync')[0].player_info
        assert.deepEqual(players[0].attr.infos, attr.infos)
        const enemy = Array.from({ length: 8 }, (_, i) => source(i + 9))
        assert.deepEqual(
            players[1].attr.infos.map((p) => p.pet_guid.guid),
            enemy,
        )
        assert(players[1].attr.infos.every((p) => p.pet_guid.is_trial && p.pet_guid.id === p.pet_guid.guid))
        const objects = f
            .decode(loaded, 'SCProtoBatchObjAppearNtf')
            .flatMap((p) => p.obj)
            .filter((o) => o.obj.obj_type === 20)
        assert.equal(objects.length, 16)
        const sources = new Set([...self, ...enemy])
        for (const o of objects) {
            const data = o.obj.obj_data[0].cli_battle_data
            assert(!sources.has(o.agent_uid))
            assert(sources.delete(data.pet_base_data.source_pet_guid))
        }
        assert.equal(sources.size, 0)
        const ready = f.call('MultiCampaignPlayerLoadFinish')
        assert.deepEqual(
            f.decode(ready, 'SCProtoKiboDuelArenaCardInfoSync').map((row) => row.pet_guids),
            [self],
        )
        const picked = f.call('KiboDuelArenaSetFirstReq', { pet_guid: self[1] })
        assert.equal(f.decode(picked, 'SCProtoKiboDuelArenaFirstInfoSync')[0].pet_guid, self[1])
        f.call('KiboDuelArenaFirstConfirmReq')
        assert.equal(f.state().kiboDuelFirstGuid, self[1])
        assert.deepEqual(f.state().kiboDuelGroups[0], group)
    } finally {
        f.close()
    }
})
