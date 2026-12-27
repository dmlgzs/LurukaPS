import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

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
        assert.deepEqual(f.decode(start, 'SCProtoKiboDuelArenaCardInfoSync')[0].pet_guids, self)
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
        f.call('MultiCampaignPlayerLoadFinish')
        const picked = f.call('KiboDuelArenaSetFirstReq', { pet_guid: self[1] })
        assert.equal(f.decode(picked, 'SCProtoKiboDuelArenaFirstInfoSync')[0].pet_guid, self[1])
        f.call('KiboDuelArenaFirstConfirmReq')
        assert.equal(f.state().kiboDuelFirstGuid, self[1])
        assert.deepEqual(f.state().kiboDuelGroups[0], group)
    } finally {
        f.close()
    }
})
