import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { FrameReader, encodeFrame } from '../src/wire.js'

test('a closed connection reports why it ended and whether a fight was running', async () => {
    const lines = [],
        server = await startServer(
            { ...configuration(), gamePort: 0, httpPort: 0, database: ':memory:', idleTimeout: 1500 },
            { warn: () => {}, info: (line) => lines.push(String(line)) },
        ),
        entry = server.protocol.byName.get('CSProtoEnterGame'),
        reported = async (count) => {
            const until = Date.now() + 6000
            for (;;) {
                const found = lines.filter((line) => line.startsWith('Connection closed'))
                if (found.length >= count) return found
                if (Date.now() > until) throw Error('No close report: ' + JSON.stringify(lines))
                await new Promise((resolve) => setTimeout(resolve, 20))
            }
        },
        enter = async () => {
            const socket = net.connect(server.tcp.address().port, '127.0.0.1'),
                reader = new FrameReader(),
                frames = []
            socket.on('data', (chunk) => frames.push(...reader.feed(chunk)))
            socket.on('error', () => {})
            await once(socket, 'connect')
            socket.write(
                encodeFrame({ id: entry.id, seq: 1 }, server.protocol.encode(entry.req, { open_id: 'close-reason' })),
            )
            const until = Date.now() + 6000
            let frame
            while (!(frame = frames.find(({ id }) => id === entry.id))) {
                if (Date.now() > until) throw Error('No login reply')
                await new Promise((resolve) => setTimeout(resolve, 20))
            }
            return { socket, account: server.protocol.decode(entry.rsp, frame.payload).player_id }
        }
    try {
        const { account } = await enter()
        const second = await enter()
        assert.match(
            (await reported(1))[0],
            new RegExp(`account=${account} reason=replaced-by-new-login in_battle=false`),
        )
        const enemy = ((3n << 56n) | 300307n).toString()
        server.store.transact(account, 0, (s) => {
            s.combat = {
                map_id: s.world.map_id,
                skills: {},
                bullets: {},
                elements: {},
                entities: {},
                hatred: {
                    objects: {},
                    players: { [account]: { id: String(account), target_obj_ids: [enemy], player_obj_ids: [] } },
                },
            }
        })
        second.socket.destroy()
        assert.match((await reported(2))[1], /reason=client in_battle=true/)
        await enter()
        assert.match((await reported(3))[2], /reason=idle-timeout/)
    } finally {
        await server.close()
    }
})
