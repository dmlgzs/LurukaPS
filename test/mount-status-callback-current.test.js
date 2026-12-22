import test from 'node:test'
import assert from 'node:assert/strict'
import { mountLifecycleFixture, mountProtocol as protocol, mountTables as tables } from './mount-lifecycle-fixture.js'

test('mount challenge publishes changed movement states before ACK and keeps duplicate reports and short-press exit stable', () => {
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
        const playable = tables.find('playable', 10077)
        assert.equal(tables.find('playable_type', playable.type).isForbidFly, 0)
        assert(String(tables.find('mount', 500026).moveType).split('|').includes('2'))
        const object = tables
            .get('worldmap_100')
            .find(
                (row) =>
                    row.expandId === playable.id && tables.find('world_spawner', row.spawnerId)?.objectType === 101,
            )
        assert(object)
        f.store.transact(f.session.id, 0, (state) => {
            Object.assign(state.world, tables.position(tables.find('world_borthpos', 10045)))
            const [x, y, z] = object.position.split('|').map((value) => Math.round(Number(value) * 100))
            state.world.pos = { x, y, z }
            delete state.combat
        })
        f.call('PlayableStart', { u32: playable.id })
        assert.equal(f.state().playableRuns[playable.id].status, 1)
        const before = structuredClone(f.state().player.group_mgrs)
        consume(f.mount(), f.guid(500026), 1)
        const substate = (value) => {
            const packets = f.call('WorldMapPlayerMountStatus', { u32: value })
            const ack = packets.findIndex((packet) => packet.id === 9116)
            const updates = packets.filter((packet) => packet.id === 9103)
            assert.equal(updates.length, 1, 'a real movement-state change needs one authoritative delta')
            assert(packets.indexOf(updates[0]) < ack)
            const update = protocol.decode('WorldMapNotify', updates[0].payload)
            const player = update.map_info.players[0]
            assert.equal(update.cmd, 17)
            assert.equal(player.mount, f.guid(500026), 'movement changes keep the same mount identity')
            assert.equal(player.mount_status, value)
            assert.equal(player.status, 1)
            assert.equal(player.group, undefined)
        }
        substate(1)
        substate(2)
        const duplicate = f.call('WorldMapPlayerMountStatus', { u32: 2 })
        assert(duplicate.some((packet) => packet.id === 9116))
        assert(
            !duplicate.some((packet) => packet.id === 9103),
            'duplicate reports must not replay mount synchronization',
        )
        consume(f.leave(), '0', 0)
        // Also repair the client's mount identity when the server is already
        // clear, e.g. a scene cleanup happened before the leave request arrived.
        consume(f.leave(), '0', 0)
        assert.deepEqual(f.state().player.group_mgrs, before)
    } finally {
        f.store.close()
    }
})
