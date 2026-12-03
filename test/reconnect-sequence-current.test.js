import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ReplayWindow } from '../src/replay.js'
import { ErrorCode } from '../src/error-codes.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtGcmClient } from './helpers/obt-gcm-client.js'

test('current full reconnect metadata admits the observed entry921 then query6 without permitting a reused mutation', () => {
    const f = petModelFixture('reconnect-sequence-current')
    try {
        assert(!f.entryPackets.some((p) => p.resetRequestSequence), 'normal initial entry does not reset a live window')
        const session = {},
            replay = new ReplayWindow(),
            enter = f.protocol.byName.get('CSProtoEnterGame'),
            entry = {
                id: enter.id,
                seq: 921,
                payload: f.protocol.encode(enter.req, {
                    open_id: f.name,
                    reconnect: true,
                    server_token: f.session.token,
                }),
            }
        assert.equal(replay.find(entry), null)
        const full = f.game.dispatch(session, entry)
        // This is the same private metadata consumed by server.js after it
        // finishes encoding. No flag is accepted from a client request body.
        replay.save(
            entry,
            full.map((p) => p.payload),
            { resetSequence: full.some((p) => p.resetRequestSequence === true) },
        )
        const shield = f.protocol.byName.get('CSProtoChatGetShieldList'),
            query = { id: shield.id, seq: 6, payload: f.protocol.encode(shield.req, {}) }
        assert.equal(replay.find(query), null, 'full-client reset makes this a fresh sequence, not an expired retry')
        const response = f.game.dispatch(session, query),
            ack = response.find((p) => p.id === shield.id),
            data = f.protocol.decode(shield.rsp, ack.payload)
        assert.equal(data.err, ErrorCode.Succ)
        assert.deepEqual(data.items ?? [], [])
        assert.equal(ack.seq, query.seq)
        replay.save(
            query,
            response.map((p) => p.payload),
        )
        assert.equal(replay.high, 6)
        assert(full.some((p) => p.resetRequestSequence === true))
        assert.throws(() => replay.find({ seq: 6, id: 6110, payload: Buffer.from('mutation') }), /different/)
        replay.invalidate()
        assert.throws(() => replay.find(query), /outside/)
    } finally {
        f.store.close()
    }
})

test(
    'actual private v3 TCP full entry10 accepts query6 and still rejects a reused mutating sequence',
    { timeout: 60000 },
    async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reconnect-sequence-wire-')),
            warnings = [],
            previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG
        process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(directory, 'reward-source.jsonl')
        let server, client
        try {
            server = await startServer(
                {
                    ...configuration(),
                    host: '127.0.0.1',
                    publicHost: '127.0.0.1',
                    gamePort: 0,
                    httpPort: 0,
                    adminEnabled: false,
                    database: path.join(directory, 'private.sqlite'),
                    diagnosticsFile: path.join(directory, 'errors.jsonl'),
                    crcDelay: 0,
                    strongEncryption: true,
                    stateFlushMs: 60000,
                    entryWorldChatNoticeDelayMs: 3600000,
                },
                {
                    info() {},
                    warn(line) {
                        warnings.push(line)
                    },
                },
            )
            server.game.clock = () => 1800000000
            client = await connectObtGcmClient(server)
            const login = await client.call('Login', { open_id: 'reconnect-sequence-wire', app_version: '1.0.0' }),
                entry = await client.call(
                    'EnterGame',
                    {
                        open_id: 'reconnect-sequence-wire',
                        app_version: '1.0.0',
                        server_token: login.data.server_token,
                        reconnect: true,
                        crypto_version: 3,
                        client_public_key: client.clientPublicKey.toString('base64'),
                    },
                    { retryOf: { seq: 10 } },
                )
            assert.equal(entry.frame.error, 0)
            assert.equal(entry.data.reconnect, true)
            const typeId = server.protocol.byName.get('CSProtoEnterGameType').id,
                type = client.trace.find((frame) => frame.id === typeId)
            assert.equal(server.protocol.decode(server.protocol.byId.get(typeId).rsp, type.payload).enter_type, 3)
            const query = await client.call('ChatGetShieldList', {}, { retryOf: { seq: 6 } })
            assert.equal(query.frame.error, 0)
            assert.equal(query.frame.seq, 6)
            assert.equal(query.frame.flag & 4, 4)
            assert.equal(query.data.err, ErrorCode.Succ)
            assert(!warnings.some((line) => line.includes('outside replay window')))
            const original = server.store.load(login.data.pid).state.player.basic_info.sign,
                repeated = client.encode(
                    'ChangeSign',
                    { sign: Buffer.from('must not commit').toString('base64') },
                    { retryOf: { seq: 6 } },
                )
            await client.transmit(repeated)
            await client.closed()
            assert.equal(server.store.load(login.data.pid).state.player.basic_info.sign, original)
            assert(warnings.some((line) => line.includes('Sequence reused for a different request')))
        } finally {
            if (client) await client.close()
            if (server) await server.close()
            if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
            else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
            assert(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep))
            fs.rmSync(directory, { recursive: true, force: true })
        }
    },
)
