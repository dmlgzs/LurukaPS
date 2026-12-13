import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { once } from 'node:events'
import { configuration } from '../src/config.js'
import { Store } from '../src/store.js'
import { startServer } from '../src/server.js'
import { FrameReader, encodeFrame } from '../src/wire.js'

test(
    'v5 defers one TCP stream, keeps ping responsive and drops a replaced owner before dispatch',
    { timeout: 30000 },
    async (t) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-scheduling-'))
        t.after(() => {
            for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name))
            fs.rmdirSync(dir)
        })
        const database = path.join(dir, 'offline.sqlite')
        new Store(database, { layoutVersion: 5 }).close()
        const server = await startServer(
            {
                ...configuration(),
                host: '127.0.0.1',
                gamePort: 0,
                httpPort: 0,
                database,
                diagnosticsFile: path.join(dir, 'test.jsonl'),
                adminEnabled: false,
                strongEncryption: false,
                crcDelay: 0,
            },
            { warn: () => {} },
        )
        const { protocol, game, store } = server
        const sockets = []
        async function connect() {
            const socket = net.connect(server.tcp.address().port, '127.0.0.1')
            sockets.push(socket)
            await once(socket, 'connect')
            return socket
        }
        function packet(seq, name, request = {}) {
            const entry = protocol.byName.get('CSProto' + name)
            return encodeFrame({ id: entry.id, seq }, protocol.encode(entry.req, request))
        }
        async function exchange(socket, frame) {
            const data = once(socket, 'data')
            socket.write(frame)
            const [buffer] = await data
            return [...new FrameReader().feed(buffer)][0].id
        }
        const barrier = Promise.withResolvers(),
            paused = Promise.withResolvers()
        const dispatch = game.dispatch.bind(game),
            overlap = game.canOverlapFlush.bind(game)
        let pending = null,
            entered = 0
        Object.defineProperty(store, 'activeFlush', { get: () => pending, configurable: true })
        game.canOverlapFlush = (session, id) => {
            const ok = overlap(session, id)
            if (!ok) paused.resolve()
            return ok
        }
        game.dispatch = (session, frame) => {
            if (frame.id === 5001) entered++
            return dispatch(session, frame)
        }
        try {
            const a = await connect(),
                b = await connect(),
                req = { open_id: 'flush-test' }
            assert.equal(await exchange(a, packet(1, 'Login', req)), 1001)
            pending = barrier.promise
            a.write(Buffer.concat([packet(2, 'EnterGame', req), packet(3, 'Ping')]))
            await paused.promise
            assert.equal(await exchange(b, packet(1, 'Ping')), protocol.byName.get('CSProtoPing').id)
            pending = null
            const disconnected = once(a, 'close')
            assert.equal(await exchange(b, packet(2, 'Login', req)), 1001)
            await disconnected
            barrier.resolve()
            await new Promise((resolve) => setImmediate(resolve))
            assert.equal(entered, 0)
            const resume = Promise.withResolvers()
            const waiting = Promise.withResolvers()
            const c = await connect()
            game.canOverlapFlush = (session, id) => {
                const ok = overlap(session, id)
                if (!ok) waiting.resolve()
                return ok
            }
            const received = [],
                reader = new FrameReader(),
                done = Promise.withResolvers()
            c.on('data', (buf) => {
                for (const frame of reader.feed(buf)) received.push(frame.id)
                if (received.length === 2) done.resolve()
            })
            pending = resume.promise
            c.write(Buffer.concat([packet(1, 'Login', { open_id: 'resume-test' }), packet(2, 'Ping')]))
            await waiting.promise
            assert.deepEqual(received, [])
            pending = null
            resume.resolve()
            await done.promise
            assert.deepEqual(received, [1001, protocol.byName.get('CSProtoPing').id])

            const failed = Promise.withResolvers(),
                audit = Promise.withResolvers()
            let audits = 0
            const record = store.recordFailure.bind(store)
            store.recordFailure = (...args) => {
                audits++
                return record(...args)
            }
            game.dispatch = (session, frame) => {
                if (frame.seq === 3 && session.openId === 'resume-test') {
                    failed.resolve()
                    throw Error('test telemetry failure')
                }
                return dispatch(session, frame)
            }
            pending = audit.promise
            const reply = exchange(c, packet(3, 'Ping'))
            await failed.promise
            try {
                assert.equal(await exchange(b, packet(3, 'Ping')), protocol.byName.get('CSProtoPing').id)
                assert.equal(audits, 0)
            } finally {
                pending = null
                audit.resolve()
            }
            assert.equal(await reply, protocol.byName.get('CSProtoPing').id)
            assert.equal(audits, 1)
        } finally {
            pending = null
            barrier.resolve()
            delete store.activeFlush
            for (const socket of sockets) socket.destroy()
            await server.close()
        }
    },
)
