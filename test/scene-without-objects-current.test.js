import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { tableExportManifest } from '../src/table-source.js'

test('an object request in a scene without an object table is refused as an unknown object', () => {
    const f = petModelFixture('scene-without-objects'),
        map = 6304012
    try {
        assert(f.tables.find('world_city', map))
        assert(!tableExportManifest(f.tables).names.has('worldmap_' + map))
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = map
        })
        const before = f.state()
        assert.throws(
            () => f.call('TryCreateWorldObj', { objs: ['216172782113783813'] }),
            (error) => error.message === 'Object is not in current map' && Number.isInteger(error.code),
        )
        assert.deepEqual(f.state(), before)
    } finally {
        f.store.close()
    }
})
