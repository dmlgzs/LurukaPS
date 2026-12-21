import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountProtocol as protocol } from './mount-lifecycle-fixture.js'

test('mount entry and short-press exit publish state before success without replaying mount setup on 9116', () => {
    const f = mountLifecycleFixture('mount-status-callback-current')
    const consume = (packets, mount, status) => {
        const ack = packets.findIndex((packet) => packet.id === 9117)
        assert(ack >= 0)
        const updates = packets.map((packet, index) => ({ packet, index })).filter(({ packet }) => packet.id === 9103)
        assert(updates.length >= 2)
        const commands = []
        for (const { packet, index } of updates) {
            assert(index < ack, 'mount/status must reach the client before its 9117 success callback')
            const data = protocol.decode('WorldMapNotify', packet.payload)
            commands.push(data.cmd)
            const player = data.map_info.players[0]
            assert.equal(player.mount, mount)
            assert.equal(player.status, status)
            assert.equal(player.group, undefined)
            if (status === 0) assert.equal(player.move.length, 0)
        }
        assert(commands.includes(17))
        assert(commands.includes(25))
    }
    try {
        const before = structuredClone(f.state().player.group_mgrs)
        consume(f.mount(), f.guid(500026), 1)
        const substatus = f.call('WorldMapPlayerMountStatus', { u32: 2 })
        assert(substatus.some((packet) => packet.id === 9116))
        assert(!substatus.some((packet) => packet.id === 9103), 'a local substate report must not replay WMCT_MOUNT')
        consume(f.leave(), '0', 0)
        // Also repair the client's mount identity when the server is already
        // clear, e.g. a scene cleanup happened before the leave request arrived.
        consume(f.leave(), '0', 0)
        assert.deepEqual(f.state().player.group_mgrs, before)
    } finally {
        f.store.close()
    }
})
