import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

// Official 20261211002946 lines 113–118. Both inputs acknowledge the old
// scene. The movement timestamp advances despite its pre-transfer position.
test('11073 sampled before the position push cannot undo 9132 or seed fall recovery', async () => {
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            httpPort: 0,
            gamePort: 0,
            database: ':memory:',
            warmUp: false,
            strongEncryption: false,
        },
        { warn() {}, info() {}, log() {}, error() {} },
    )
    let client
    try {
        client = await connectObtClient(server)
        const uid = await client.login('pose-order')
        const { tables } = server.game
        const original = { x: -20064, y: 14656, z: -67909 }
        server.store.transact(uid, 0, (s) => {
            s.tasks = []
            delete s.pendingTaskScene
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10045)), {
                pos: original,
                points: [100008],
            })
            delete s.combat
        })
        const world = () => server.store.load(uid).state.world
        const manager = server.store.load(uid).state.player.group_mgrs.find((g) => g.type === 1)
        const uuid = manager.groups.find((g) => g.id === manager.cur_group).control
        const move = (pos, timestamp) => ({
            move_msg: { map_id: 100, move: [{ uuid, info: { pos, angle: 42, is_ground: 1, timestamp } }] },
        })
        const destination = tables.position(tables.find('world_borthpos', 100008)).pos
        const before = client.trace.length
        const transfer = client.encode('WorldPoint', { point_id: 100008, client_trans_data: 2 })
        const previous = client.encode('StateUpdate', move(original, '1796920201724'))
        client.socket.write(Buffer.concat([transfer.raw, previous.raw]))
        const result = await client.wait(9132, transfer.seq)
        await client.barrier()
        const received = client.trace.slice(before)
        assert.equal(result.error, 0)
        const position = received.find((p) => p.id === 9103)
        assert(position && position.pushSeq > 0)
        assert.equal(
            received.some((p) => p.id === 11074),
            false,
        )
        assert.deepEqual(world().pos, destination)
        assert.equal(world().fall_recovery?.ground, undefined)
        const fresh = { ...destination, y: destination.y + 3 }
        client.send('StateUpdate', move(fresh, '1796920203740'))
        await client.barrier()
        assert.deepEqual(world().pos, fresh)
        assert.deepEqual(world().fall_recovery.ground.pos, fresh)
        assert.equal(client.trace.slice(before).filter((p) => p.id === 11074).length, 1)
    } finally {
        await client?.close()
        await server.close()
    }
})
