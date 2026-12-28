import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { combatState } from '../src/combat-state.js'

test('9100 photo backdrop changes keep the original 9108 return position and active pet across 9811 too', (t) => {
    const f = petModelFixture('photo-scene-return-current')
    t.after(() => f.store.close())
    const pet = f.owned(500024)
    const hero = f.state().player.heros_info.heros.find((h) => h.type === 1)
    f.call('QuickChangeGroupInfo', { type: 1, id: 1, infos: [{ hero_guid: hero.guid, pet_guid: pet.guid }] })
    const origin = f.tables.position(f.tables.find('world_borthpos', 10045))
    origin.pos.x += 2
    f.store.transact(f.session.id, 0, (s) => {
        delete s.pendingTaskScene
        Object.assign(s.world, origin)
        combatState(s, 1800000000).petSp = { [pet.guid]: 37 }
    })
    const backgrounds = f.tables.get('world_city').filter((c) => c.type === 20)
    const enter = (map_id) => f.call('EnterWorldMap', { map_id, point_id: 0 })
    const verify = (frames) => {
        const s = f.state()
        assert.equal(s.world.map_id, origin.map_id)
        assert.deepEqual(s.world.pos, origin.pos)
        assert.equal(s.combat?.map_id, s.world.map_id)
        assert.equal(s.combat.petSp[pet.guid], 37)
        const decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
        assert(frames.some((p) => p.id === 9103 && decode(p).cmd === 256 && decode(p).map_id === origin.map_id))
        assert(frames.some((p) => p.id === 10009 && decode(p).infos.some((r) => r.uuid === pet.guid && r.sp === 37)))
    }
    enter(backgrounds[0].id)
    assert.equal(f.state().world.map_id, backgrounds[0].id)
    enter(backgrounds[1].id)
    assert.equal(f.state().world.map_id, backgrounds[1].id)
    assert.deepEqual(
        f.state().worldHistory.map((p) => p.map_id),
        [origin.map_id],
    )
    // A legacy visit may still have pushed a previous backdrop.
    f.store.transact(f.session.id, 0, (s) =>
        s.worldHistory.push(f.tables.position(f.tables.find('world_borthpos', 85001))),
    )
    verify(f.call('WorldMapReturnLast'))
    enter(backgrounds[0].id)
    verify(f.call('QuitPhotoGraphScene'))
})
