import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'

test('5001 restores a missing captured actor without settling offline energy or reissuing the catch', () => {
    const name = 'captured-login-recovery',
        f = petModelFixture(name),
        guid = '216172782119884241'
    try {
        assert.equal(f.tables.find('worldmap_100', 6100433).expandId, 5224)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            const hero = s.player.heros_info.battle_infos[0]
            hero.sp = 7
            s.petCaptureResults = { [guid]: { map_id: 100, time: 1799999900 } }
            delete s.combat
        })
        const before = f.state()
        const packets = f.call('EnterGame', { open_id: name, reconnect: true }, {})
        assert(packets.some((p) => p.id === 5001))
        const after = f.state()
        assert.equal(after.combat.entities[guid].captured, true)
        assert.equal(after.combat.entities[guid].hp, 0)
        assert.deepEqual(after.petCaptureResults, before.petCaptureResults)
        assert.equal(after.pets.length, before.pets.length)
        assert.equal(after.player.heros_info.battle_infos[0].sp, 7)
        assert.equal(after.combat.energyUpdatedAtMs, undefined)
    } finally {
        f.store.close()
    }
})
