import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { gmHelpMessages, gmHelpText } from '../src/gm-help.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'
import { Protocol } from '../src/protocol.js'
import { Tables } from '../src/player.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

const bytes = (value) => Buffer.from(value).toString('base64')

test('world /help delivers the guide only to its requester using the unchanged automatic notice sender', async () => {
    const config = configuration(),
        server = await startServer(
            {
                ...config,
                host: '127.0.0.1',
                publicHost: '127.0.0.1',
                gamePort: 0,
                httpPort: 0,
                database: ':memory:',
                diagnosticsFile: '',
                entryWorldChatNoticeDelayMs: 0,
            },
            { info() {}, warn() {} },
        ),
        clients = []
    const decode = (frame) => server.protocol.decode(server.protocol.byId.get(frame.id).rsp, frame.payload)
    try {
        const requester = await connectObtClient(server)
        clients.push(requester)
        const id = await requester.login('gm-help-requester'),
            notice = decode(await requester.wait(9932))
        assert.equal(notice.chat.msg, server.store.load(id).state.player.basic_info.sign)
        assert.equal(notice.chat.player_id, 0)
        assert.equal(
            server.game.tables.find('chat_bubble', notice.chat.bubbleId)?.isDefault,
            1,
            'Local notices must select a real current default bubble instead of an unconfigured zero ID',
        )
        assert.equal(Buffer.from(notice.chat.basic_info.name, 'base64').toString(), 'Dimole')
        assert.deepEqual(notice.chat.basic_info.stand_plates, { profile: 10114, profile_frame: 10231 })

        const peer = await connectObtClient(server)
        clients.push(peer)
        const peerId = await peer.login('gm-help-peer')
        await peer.wait(9932)
        const peerBefore = server.store.load(peerId)
        server.store.transact(id, 0, (state) => {
            state.chatWorldRoom = 2
        })
        await requester.call('ChatWorldJoin', { sysId: '2' })
        const assets = structuredClone(server.store.load(id).state.player.sbag_infos)
        const response = await requester.call('AddChat', {
            target: { chat_type: 2, tid: '18446744073709551615' },
            type: 0,
            msg: bytes('/help'),
        })
        assert.equal(response.frame.error, 0)
        assert.equal(response.data.ban_time, 0)
        const gm = decode(await requester.wait(19903))
        assert.equal(Buffer.from(gm.result, 'base64').toString(), gmHelpText)
        const messages = []
        for (let index = 0; index < 4; index++) {
            const frame = await requester.wait(9932),
                value = decode(frame),
                text = Buffer.from(value.chat.msg, 'base64').toString('utf8')
            assert.equal(frame.error, 0)
            assert.deepEqual(value.target, { chat_type: 2, tid: '2' })
            assert.equal(value.chat.player_id, 0)
            assert.equal(value.chat.type, 0)
            assert.deepEqual(value.chat.basic_info, notice.chat.basic_info)
            assert.equal(value.chat.bubbleId, notice.chat.bubbleId)
            assert(text.startsWith(`GM 指令说明（${index + 1}/4）`))
            messages.push(text)
        }
        assert.deepEqual(messages, gmHelpMessages)
        const message = messages.join('\n\n')
        assert.equal(message, gmHelpText, 'All four messages must preserve the complete native GM guide')
        assert.match(message, /\/acceptall.*dev/)
        assert.match(message, /\/statboost.*重连失效/)
        assert.match(message, /\/teleport/)
        await peer.barrier()
        assert.equal(peer.queue.filter((frame) => frame.id === 9932).length, 0)
        assert.deepEqual(server.store.load(peerId), peerBefore)
        assert.deepEqual(server.store.load(id).state.player.sbag_infos, assets)
        assert.equal(server.store.db.prepare('SELECT count(*) AS n FROM chat_messages').get().n, 0)

        const invalid = await requester.call('AddChat', { target: { chat_type: 2 }, msg: bytes('/help extra') })
        assert.equal(invalid.frame.error, ErrorCode.InvalidArgument)
        await requester.barrier()
        assert.equal(requester.queue.filter((frame) => frame.id === 9932).length, 0)
        const native = await requester.call('GMCommand', { command: bytes('help') })
        assert.equal(native.frame.error, 0)
        assert.equal(Buffer.from(decode(await requester.wait(19903)).result, 'base64').toString(), gmHelpText)
        await requester.barrier()
        assert.equal(requester.queue.filter((frame) => frame.id === 9932).length, 0)
    } finally {
        for (const client of clients) await client.close()
        await server.close()
    }
})

test('disabled GM rejects /help without emitting a chat reply or changing saved state', () => {
    const config = configuration(),
        protocol = new Protocol(config.base),
        store = new Store(':memory:'),
        game = new Game(protocol, store, new Tables(config.tables), { gmEnabled: false }),
        session = {}
    const call = (name, value) => {
        const entry = protocol.byName.get('CSProto' + name)
        return game.dispatch(session, { id: entry.id, seq: 1, payload: protocol.encode(entry.req, value) })
    }
    try {
        call('EnterGame', { open_id: 'gm-help-disabled' })
        const before = store.load(session.id)
        assert.throws(
            () => call('AddChat', { target: { chat_type: 2 }, msg: bytes('/help') }),
            (error) => error.code === ErrorCode.InvalidArgument && /disabled/.test(error.message),
        )
        assert.deepEqual(store.load(session.id), before)
        assert.equal(store.db.prepare('SELECT count(*) AS n FROM chat_messages').get().n, 0)
    } finally {
        store.close()
    }
})
