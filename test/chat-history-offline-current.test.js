import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { chatShieldFixture } from './chat-shield-fixture.js'

test('reading a conversation never opens the save of the other player', (t) => {
    const f = chatShieldFixture('history-offline'),
        { store, a, b, call, send, reply } = f
    t.after(() => store.close())
    send(a, b, 'one')
    send(b, a, 'two')
    // Every way to a save goes through one of these.
    const opened = []
    for (const name of ['read', 'load']) {
        const original = store[name]
        store[name] = function (id, ...rest) {
            opened.push(id)
            return original.call(this, id, ...rest)
        }
    }
    const texts = (chats) => chats.map((row) => Buffer.from(row.msg, 'base64').toString())
    const all = reply(call(a, 'ChatSyncNew', { pids: [b.id] }), f.protocol.byName.get('CSProtoChatSyncNew').id)
    assert.deepEqual(texts(all.chat_infos[0].chats), ['one', 'two'])
    call(a, 'ReadFriendChat', { id: b.id })
    assert(!opened.includes(b.id), 'opened ' + opened)
    assert.throws(() => call(a, 'ChatSyncNew', { pids: [999999] }), { code: ErrorCode.InvalidTarget })
    // Sending still has to respect the blacklist of an offline player.
    store.transact(b.id, 0, (s) => {
        s.blockedPlayers = [a.id]
    })
    assert.throws(() => send(a, b, 'three'), { code: ErrorCode.TargetBanYou })
})
