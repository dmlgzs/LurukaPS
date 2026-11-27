import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { optimizeSyncPackets } from '../src/sync-delta.js'
import { enqueuePeerSync } from '../src/peer-sync-baseline.js'
import { currentWorldActorInfo } from '../src/current-world-player.js'
import { ErrorCode } from '../src/error-codes.js'
import { connectObtGcmClient } from './helpers/obt-gcm-client.js'

// Delivery qualification through actual loopback Gate3 sockets. The injected
// packet batches test transport/SENT semantics,not public multiplayer entry,
// NPC authority or Unity rendering. Persistent game assets remain untouched.
test(
    'current peer delivery records only accepted receiver bytes and preserves request/timer order without optimizing peer events',
    { timeout: 60000 },
    async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-peer-sent-')),
            clients = [],
            warnings = []
        let server
        try {
            server = await startServer(
                {
                    ...configuration(),
                    host: '127.0.0.1',
                    publicHost: '127.0.0.1',
                    gamePort: 0,
                    httpPort: 0,
                    database: ':memory:',
                    diagnosticsFile: path.join(directory, 'errors.jsonl'),
                    crcDelay: 0,
                    strongEncryption: true,
                    entryWorldChatNoticeDelayMs: 3600000,
                },
                { info: () => {}, warn: (line) => warnings.push(line) },
            )
            server.game.clock = () => 1800000000
            server.game.tick = () => []
            server.game.tickArena = () => []
            const protocol = server.protocol,
                sessions = new Map(),
                pending = new Map(),
                original = server.game.dispatch.bind(server.game)
            server.game.dispatch = (session, frame) => {
                const result = original(session, frame)
                if (session.id) sessions.set(session.id, session)
                const extra = pending.get(session.id) ?? []
                pending.delete(session.id)
                // Preserve normal own-snapshot optimization;directed peer rows
                // must bypass it exactly as real gameplay pushTo packets do.
                return [...result, ...optimizeSyncPackets(protocol, session, extra, 'ordinary-snapshot')]
            }
            const connect = async (account) => {
                    const client = await connectObtGcmClient(server)
                    clients.push(client)
                    const login = await client.login(account)
                    client.id = login.playerId
                    await client.barrier()
                    client.queue.length = 0
                    return client
                },
                sender = await connect('peer-sent-source'),
                receiver = await connect('peer-sent-destination'),
                session = sessions.get(receiver.id),
                senderSession = sessions.get(sender.id),
                state = server.store.load(receiver.id).state,
                uuid = state.player.heros_info.heros[0].guid,
                packet = (name, data, meta = {}) => server.game.packet(name, data, meta),
                hp = (value, meta) =>
                    packet('CSProtoObjBattleInfoSync', { infos: [{ uuid, hp: value, alive_state: 0 }] }, meta),
                emit = async (client, packets) => {
                    pending.set(client.id, packets)
                    await client.barrier()
                },
                value = (frame) => protocol.decode(protocol.byId.get(frame.id).rsp, frame.payload),
                lifeId = protocol.byName.get('CSProtoObjBattleInfoSync').id
            await emit(receiver, [hp(70)])
            assert.equal(value(await receiver.wait(lifeId)).infos[0].hp, 70)
            const source = structuredClone(senderSession.syncCache),
                attrs = packet('CSProtoHeroAttrInfoSync', currentWorldActorInfo(server.game.tables, state).attributes, {
                    recipient: receiver.id,
                }),
                life = hp(140, { recipient: receiver.id }),
                control = packet(
                    'SCProtoControlChangeByAddNtf',
                    { agent_uid: uuid, cli_data: { uuid } },
                    { recipient: receiver.id },
                ),
                start = receiver.trace.length
            await emit(sender, [attrs, life, control])
            const gotAttrs = await receiver.wait(attrs.id),
                gotLife = await receiver.wait(life.id),
                gotControl = await receiver.wait(control.id)
            assert.deepEqual(
                [gotAttrs.payload, gotLife.payload, gotControl.payload],
                [attrs.payload, life.payload, control.payload],
            )
            assert.deepEqual(
                receiver.trace
                    .slice(start)
                    .filter((frame) => [attrs.id, life.id, control.id].includes(frame.id))
                    .map((frame) => frame.id),
                [attrs.id, life.id, control.id],
            )
            assert.deepEqual(senderSession.syncCache, source)
            await emit(receiver, [hp(70)])
            assert.equal(
                value(await receiver.wait(lifeId)).infos[0].hp,
                70,
                'A newly sent peer140 must invalidate the old own70 SENT signature',
            )

            // Actual periodic push path must route the same addressed packet,
            // not write it to the tick owner or omit receiver cache bookkeeping.
            const senderStart = sender.trace.length
            let ticked = false
            server.game.tick = (id) =>
                id === sender.id && !ticked ? ((ticked = true), [hp(150, { recipient: receiver.id })]) : []
            assert.equal(value(await receiver.wait(lifeId)).infos[0].hp, 150)
            server.game.tick = () => []
            await sender.barrier()
            assert(!sender.trace.slice(senderStart).some((frame) => frame.id === lifeId))
            await emit(receiver, [hp(70)])
            assert.equal(value(await receiver.wait(lifeId)).infos[0].hp, 70)

            // Cache transaction boundaries without a live socket. Unrelated
            // buckets stay shared;only touched buckets use copy-on-write.
            const unrelated = new Map([['asset', 'unchanged']]),
                probe = { id: receiver.id, syncCache: new Map([['player.other', unrelated]]) },
                originalCache = probe.syncCache
            assert.throws(
                () => enqueuePeerSync(protocol, probe, { ...life, recipient: sender.id }, () => assert.fail('enqueue')),
                (error) => error.code === ErrorCode.GameConfig,
            )
            assert.equal(probe.syncCache, originalCache)
            assert.throws(() =>
                enqueuePeerSync(protocol, probe, { ...life, payload: Buffer.from([255]) }, () =>
                    assert.fail('enqueue'),
                ),
            )
            assert.equal(probe.syncCache, originalCache)
            assert.throws(
                () =>
                    enqueuePeerSync(protocol, probe, life, () => {
                        throw Error('queue-refused')
                    }),
                /queue-refused/,
            )
            assert.equal(probe.syncCache, originalCache)
            assert.equal(
                enqueuePeerSync(protocol, probe, life, () => false),
                false,
                'Backpressure still enqueues bytes',
            )
            assert.notEqual(probe.syncCache, originalCache)
            assert.equal(probe.syncCache.get('player.other'), unrelated)
            assert.equal(originalCache.has('battle.infos'), false)
            const beforeScene = probe.syncCache
            enqueuePeerSync(
                protocol,
                probe,
                packet(
                    'CSProtoWorldMapSync',
                    { cmd: 256, map_id: 646, creator_id: sender.id, map_info: { map_id: 646, creator_id: sender.id } },
                    { recipient: receiver.id },
                ),
                () => true,
            )
            assert.equal(probe.syncCache.has('battle.infos'), false)
            assert(beforeScene.has('battle.infos'))
            assert.equal(probe.syncCache.get('player.other'), unrelated)

            // Fail the actual receiving connection's Gate encoding before its
            // socket write. Its old SENT map must not advance to the unsent HP.
            const beforeFailure = structuredClone(session.syncCache)
            session.gcmCipher.seal = () => {
                throw Error('injected-peer-encode-failure')
            }
            await emit(sender, [hp(180, { recipient: receiver.id })])
            await receiver.closed()
            assert.deepEqual(session.syncCache, beforeFailure)
            assert(warnings.some((line) => line.includes('injected-peer-encode-failure')))
            const offlineStart = sender.trace.length
            await emit(sender, [hp(190, { recipient: receiver.id })])
            assert(
                !sender.trace.slice(offlineStart).some((frame) => frame.id === lifeId),
                'An offline directed packet must never fall through to the sender',
            )
        } finally {
            for (const client of clients) await client.close()
            await server?.close()
            // Only these exact files from our own newly created temp directory.
            const diagnostic = path.join(directory, 'errors.jsonl')
            if (fs.existsSync(diagnostic)) fs.unlinkSync(diagnostic)
            fs.rmdirSync(directory)
        }
    },
)
