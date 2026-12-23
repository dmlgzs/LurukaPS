import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'

test('world-only entry reuses the native route without constructing an unused equipment effects index', () => {
    const f = achievementFixture('world-native-cold-index', ':memory:', { storeOptions: { layoutVersion: 5 } })
    try {
        f.store.setOnline(f.session.id, true, f.session.token)
        assert.equal(f.game.equipmentCommand, undefined)
        f.call('MapLoadFinish')
        assert.equal(f.state().world.map_load_finished.map_id, f.state().world.map_id)
        assert.equal(
            f.game.equipmentCommand,
            undefined,
            'a scene-only session must not pay for the equipment effects index',
        )
        f.call('GamePause', { operate: true, game_time: '0' })
        assert.equal(f.game.equipmentCommand, undefined)
    } finally {
        f.store.close()
    }
})
