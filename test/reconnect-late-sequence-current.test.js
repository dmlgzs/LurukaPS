import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { connectObtGcmClient } from './helpers/obt-gcm-client.js'

test(
    'actual private v3 TCP accepts the observed full entry21 query10 then first hatred8 while retaining mutation replay protection',
    { timeout: 60000 },
    async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reconnect-late-wire-')),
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
            const login = await client.call('Login', { open_id: 'reconnect-late-wire', app_version: '1.0.0' }),
                entry = await client.call(
                    'EnterGame',
                    {
                        open_id: 'reconnect-late-wire',
                        app_version: '1.0.0',
                        server_token: login.data.server_token,
                        reconnect: true,
                        crypto_version: 3,
                        client_public_key: client.clientPublicKey.toString('base64'),
                    },
                    { retryOf: { seq: 21 } },
                )
            assert.equal(entry.frame.error, 0)
            const typeId = server.protocol.byName.get('CSProtoEnterGameType').id,
                type = client.trace.find((frame) => frame.id === typeId)
            assert.equal(server.protocol.decode(server.protocol.byId.get(typeId).rsp, type.payload).enter_type, 3)
            const query = await client.call('ChatGetShieldList', {}, { retryOf: { seq: 10 } })
            assert.equal(query.frame.error, 0)
            const hatred = await client.call(
                'HatredResetSync',
                { is_player: true, obj_id: login.data.pid },
                { retryOf: { seq: 8 } },
            )
            assert.equal(hatred.frame.error, 0)
            assert.equal(hatred.frame.seq, 8)
            assert.equal(hatred.frame.flag & 4, 4)
            assert.equal(String(hatred.data.obj_id), String(login.data.pid))
            assert(!warnings.some((line) => line.includes('outside replay window')))
            const original = server.store.load(login.data.pid).state.player.basic_info.sign
            await client.transmit(
                client.encode(
                    'ChangeSign',
                    { sign: Buffer.from('must not commit').toString('base64') },
                    { retryOf: { seq: 8 } },
                ),
            )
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
