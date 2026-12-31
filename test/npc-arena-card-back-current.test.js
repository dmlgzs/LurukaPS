import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current11802 publishes card type for owned captures and basic current NPC/trial presentation without rewriting origins', () => {
    const f = npc501Fixture('duel-card-back-current')
    try {
        f.prepare()
        let ownedGuid
        f.store.transact(f.session.id, 0, (state) => {
            const entry = state.kiboDuelGroups[0].pet_guids.find((p) => !p.is_trial)
            ownedGuid = entry.guid
            state.pets.find((p) => p.guid === ownedGuid).catch_item = 1000002
        })
        const created = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        assert.equal(f.decode(created, 'SCProtoKiboDuelArenaFirstInfoSync').length, 0)
        const loaded = f.call('MultiCampaignPlayerLoaded')
        assert.equal(f.decode(loaded, 'SCProtoKiboDuelArenaFirstInfoSync').length, 0)
        const ready = f.call('MultiCampaignPlayerLoadFinish')
        const picks = f.decode(ready, 'SCProtoKiboDuelArenaFirstInfoSync')
        assert.equal(picks.length, 2)
        assert.equal(picks[0].catch_item, 1)
        const npc = picks[1]
        assert.equal(npc.pet_guid, '0')
        assert.equal(npc.catch_item, 1)
        assert.equal(npc.id, f.state().combat.npcDuel.npc_id)
        const selected = f.call('KiboDuelArenaSetFirstReq', { pet_guid: ownedGuid })
        const card = f.decode(selected, 'SCProtoKiboDuelArenaFirstInfoSync')[0]
        assert.equal(card.catch_item, f.tables.find('common_item', 1000002).subId)
        assert.notEqual(card.catch_item, 1000002)
        assert(f.tables.get('pet_catchitem').some((r) => r.type === card.catch_item && r.cardBgImg))
        assert.equal(f.state().pets.find((p) => p.guid === ownedGuid).catch_item, 1000002)
    } finally {
        f.close()
    }
})
