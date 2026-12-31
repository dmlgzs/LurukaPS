import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'

test('5001 and 5010 identify the permanent avatar in 1.1 without overriding incremental 5008 updates', () => {
    const f = achievementFixture('main-guid-11')
    const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const view = (packets) => decode(packets.find((p) => p.id === 5001)).data.heros_info
    try {
        const first = view(f.entryPackets)
        const hero = first.heros.find((h) => h.type === 1)
        assert.equal(first.active_main_hero_guid, hero.guid)
        const packets = f.call('PlayerCustomData', {
            name: Buffer.from('星河').toString('base64'),
            wardrobe_info: { sex: 1 },
        })
        const selected = packets
            .filter((p) => p.id === 5008)
            .map(decode)
            .find((p) => p.heros_info?.heros.some((h) => h.type === 1))
        // HeroManager checks ShouldSerializeActiveMainHeroGuid. A gender
        // change reuses the same GUID, so delta compression omits it.
        assert.equal(selected.heros_info.active_main_hero_guid, undefined)
        const active = selected.heros_info.heros.find((h) => h.type === 1)
        assert.equal(active.guid, first.active_main_hero_guid)
        const full = decode(f.game.packet('CSProtoSyncPlayerData', { heros_info: f.state().player.heros_info }))
        assert.equal(full.heros_info.active_main_hero_guid, active.guid)
        assert.equal(active.conf_id, 199002)
        const delta = decode(
            f.game.packet('CSProtoSyncPlayerData', { heros_info: { heros: [{ guid: hero.guid, hero_lv: 3 }] } }),
        )
        assert.equal(delta.heros_info.active_main_hero_guid, undefined)
        assert.equal(f.state().player.heros_info.active_main_hero_guid, undefined)
    } finally {
        f.store.close()
    }
})
