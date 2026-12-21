import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountProtocol as protocol } from './mount-lifecycle-fixture.js'

test('late movement reports cannot survive dismount or seed the next ride', () => {
    const f = mountLifecycleFixture('mount-substatus-residual-current')
    try {
        f.mount()
        f.call('WorldMapPlayerMountStatus', { u32: 2 }) // Current WMPMST_FLY.
        assert.equal(f.state().world.mount_status, 2)
        f.leave()
        f.call('WorldMapPlayerMountStatus', { u32: 2 })
        assert.equal(f.state().world.mount_status, 0)
        assert.equal(f.state().world.mount, '0')
        assert.equal(f.state().world.status, 0)

        // A legacy GLIDE value can already exist before this fix is deployed.
        f.store.transact(f.session.id, 0, (state) => {
            state.world.mount_status = 5
        })
        const entered = f.mount()
        assert.equal(f.state().world.mount_status, 0)
        for (const packet of entered.filter((packet) => packet.id === 9103))
            assert.equal(protocol.decode('WorldMapNotify', packet.payload).map_info.players[0].mount_status, 0)
        f.call('WorldMapPlayerMountStatus', { u32: 1 }) // A live GROUND report is retained.
        assert.equal(f.state().world.mount_status, 1)

        // A partial earlier cleanup may leave only identity/substate behind.
        f.store.transact(f.session.id, 0, (state) => {
            state.world.status = 0
        })
        const exit = f.call('WorldMapPlayerStatus', { status: 2, arg: '0' })
        const ack = exit.findIndex((packet) => packet.id === 9117)
        const updates = exit.map((packet, index) => ({ packet, index })).filter(({ packet }) => packet.id === 9103)
        assert(updates.length >= 2)
        for (const { packet, index } of updates) {
            assert(index < ack)
            const player = protocol.decode('WorldMapNotify', packet.payload).map_info.players[0]
            assert.equal(player.mount, '0')
            assert.equal(player.mount_status, 0)
        }
        f.call('WorldMapPlayerMountStatus', { u32: 5 })
        assert.equal(f.state().world.mount_status, 0)
    } finally {
        f.store.close()
    }
})
