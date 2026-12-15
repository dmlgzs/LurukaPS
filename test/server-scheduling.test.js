import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

test('TCP burst yields before draining, preserves sequence, retry and fragmented tail', async () => {
    const server = await startServer({
        ...configuration(),
        host: '127.0.0.1',
        gamePort: 0,
        httpPort: 0,
        database: ':memory:',
        adminEnabled: false,
    })
    let client
    try {
        client = await connectObtClient(server)
        const { game } = server,
            original = game.dispatch.bind(game)
        let calls = 0,
            firstTurn
        game.dispatch = (...args) => {
            if (++calls === 1)
                setImmediate(() => {
                    firstTurn = calls
                })
            return original(...args)
        }
        const batch = Array.from({ length: 40 }, () => client.encode('Ping'))
        const tail = client.encode('Ping')
        client.socket.write(Buffer.concat([...batch.map((r) => r.raw), batch.at(-1).raw, tail.raw.subarray(0, 6)]))
        for (const r of [...batch, batch.at(-1)]) assert.equal((await client.wait(r.id, r.seq)).error, 0)
        assert(firstTurn > 0 && firstTurn <= 16)
        assert.equal(calls, 40)
        client.socket.write(tail.raw.subarray(6))
        assert.equal((await client.wait(tail.id, tail.seq)).error, 0)
        assert.deepEqual(
            client.trace.map((f) => f.seq),
            [...batch, batch.at(-1), tail].map((r) => r.seq),
        )
    } finally {
        await client?.close()
        await server.close()
    }
})
