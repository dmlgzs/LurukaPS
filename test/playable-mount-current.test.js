import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { mountLifecycleFixture, mountTables as tables } from './mount-lifecycle-fixture.js'

function challenge(f, pointId, playId) {
    const point = tables.find('world_borthpos', pointId)
    const source = tables
        .get('worldmap_' + point.cityId)
        .find((o) => o.expandId === playId && tables.find('world_spawner', o.spawnerId)?.objectType === 101)
    assert(source)
    f.store.transact(f.session.id, 0, (state) => {
        Object.assign(state.world, tables.position(point))
        const [x, y, z] = source.position.split('|').map((n) => Math.round(Number(n) * 100))
        state.world.pos = { x, y, z }
        delete state.combat
    })
    const denied = (fn) => {
        const before = structuredClone(f.state())
        assert.throws(fn, { code: ErrorCode.MapPlayStateLimit })
        assert.deepEqual(f.state(), before)
    }
    return {
        start: () => f.call('PlayableStart', { u32: playId }),
        cancel: () => f.call('PlayableCancel', { playId }),
        denied,
    }
}
test('9403 and 9117 respect the no-mount rule in both directions and 9405 releases it', () => {
    const f = mountLifecycleFixture('playable-no-mount')
    try {
        const { start, cancel, denied } = challenge(f, 10045, 10157)
        f.mount()
        denied(start)
        f.leave()
        start()
        denied(() => f.mount())
        cancel()
        f.mount()
        assert.equal(f.state().world.mount, f.guid(500026))
    } finally {
        f.store.close()
    }
})
test('a flight-only challenge accepts ground riding but blocks a flying mount even before it takes off', () => {
    const f = mountLifecycleFixture('playable-no-flight')
    try {
        const { start, cancel, denied } = challenge(f, 92101, 10120)
        const ground = f.guid(500820)
        f.call('PetSetRoulettePos', { guid: ground, pos: 2 })
        f.mount()
        f.call('WorldMapPlayerMountStatus', { u32: 1 })
        denied(start)
        f.mount(ground)
        start()
        denied(() => f.mount())
        assert.equal(f.state().world.mount, ground)
        f.leave()
        f.mount(ground)
        assert.equal(f.state().world.mount, ground)
        cancel()
        f.mount()
        assert.equal(f.state().world.mount, f.guid(500026))
    } finally {
        f.store.close()
    }
})
