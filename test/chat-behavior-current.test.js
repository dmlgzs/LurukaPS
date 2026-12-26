import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { chatBehaviorRule, chatBehaviorValue, recordAcceptedChatBehavior } from '../src/chat-behavior-progress.js'
import { achievementCatalogue } from '../src/achievements.js'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'

test('LOCAL15086 separates its condition selectors from network channels and counts each accepted SQL order once', () => {
    const tables = new Tables(configuration().tables),
        state = { player: { basic_info: { id: 1 } } },
        c = { state, id: 1 },
        value = (t) => chatBehaviorValue(tables, state, t)
    assert(chatBehaviorRule(tables, [15086, 1, 0, 1]))
    assert(!chatBehaviorRule(tables, [15086, 2, 0, 1]), 'network world2 is not the condition selector')
    assert.equal(value([15086, 1, 0, 1]), 0)
    recordAcceptedChatBehavior(c, 1, { order: 1, player_id: 1, type: 0 })
    assert.equal(value([15086, 1, 0, 1]), 0)
    recordAcceptedChatBehavior(c, 2, { order: 2, player_id: 1, type: 0 })
    assert.equal(value([15086, 1, 0, 1]), 1)
    recordAcceptedChatBehavior(c, 0, { order: 3, player_id: 1, type: 2 })
    assert.equal(value([15086, 0, 2, 5]), 1)
    recordAcceptedChatBehavior(c, 0, { order: 3, player_id: 1, type: 2 })
    assert.equal(value([15086, 0, 2, 5]), 1)
    recordAcceptedChatBehavior(c, 3, { order: 4, player_id: 1, type: 2 })
    assert.equal(value([15086, 0, 2, 5]), 2)
    state.chatBehaviorProgress = null
    assert.strictEqual(value([15086, 0, 2, 1]), null)
    assert.equal(recordAcceptedChatBehavior(c, 2, { order: 5, player_id: 1, type: 0 }), false)
    assert.strictEqual(state.chatBehaviorProgress, null)
})
test('9933 counts the longest accepted friend text by code point and rolls back 15089 with the message', () => {
    const f = fixture('nday-friend-text', ':memory:')
    const peer = {}
    try {
        const goal = 4030017
        const send = (text) =>
            f.call('AddChat', {
                target: { chat_type: 0, tid: String(peer.id) },
                type: 0,
                msg: Buffer.from(text).toString('base64'),
            })
        const length = () => chatBehaviorValue(f.tables, f.state(), [15089, 35])
        const short = '字'.repeat(33) + '🌱'
        f.call('EnterGame', { open_id: 'nday-friend-text-peer' }, peer)
        send(short + 'a')
        assert.equal(length(), 0)
        f.call('OpFriend', { optype: 2, op: 1, id: peer.id })
        f.call('OpFriend', { optype: 1, op: 1, id: f.session.id }, peer)
        send(short)
        send('abc')
        assert.equal(length(), 34)
        assert(!f.state().achievements.entries[goal]?.finishTime)
        const sync = f.protocol.byName.get('CSProtoAchievementSync')
        const encode = f.protocol.encode
        const count = () => f.store.db.prepare('select count(*) as n from chat_messages').get().n
        const previous = count()
        f.protocol.encode = function (type, data, ...rest) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === goal)) throw Error('friend-text-rollback')
            return encode.call(this, type, data, ...rest)
        }
        try {
            assert.throws(() => send(short + 'a'), /friend-text-rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.equal(count(), previous)
        assert.equal(length(), 34)
        const packets = send(short + 'a')
        assert(
            packets.some(
                (p) =>
                    p.id === sync.id &&
                    f.protocol.decode(sync.rsp, p.payload).achievements.some((r) => r.id === goal && r.count[0] === 35),
            ),
        )
        assert(f.state().achievements.entries[goal].finishTime > 0)
        assert.equal(chatBehaviorValue(f.tables, f.store.load(peer.id).state, [15089, 35]), 0)
    } finally {
        f.store.close()
    }
})
function fixture(name, file) {
    const old = process.env.LURUKAPS_TEST_LAYOUT
    process.env.LURUKAPS_TEST_LAYOUT = '5'
    try {
        return petModelFixture(name, file)
    } finally {
        if (old === undefined) delete process.env.LURUKAPS_TEST_LAYOUT
        else process.env.LURUKAPS_TEST_LAYOUT = old
    }
}
test('current file v5 chat updates achievements atomically with insertion, excludes GM/history/refusal and persists claims', () => {
    const name = 'chat-behavior-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/chat-behavior-', import.meta.url))),
        file = directory + '/private.sqlite'
    let f = fixture(name, file)
    const state = () => f.state(),
        saved = () => committedPlayer(f.store, f.session.id),
        rows = () => f.store.db.prepare('select count(*) as n from chat_messages').get().n,
        world = () => chatBehaviorValue(f.tables, state(), [15086, 1, 0, 1]),
        emoji = () => chatBehaviorValue(f.tables, state(), [15086, 0, 2, 1]),
        request = (channel, target, text, type = 0) => ({
            target: { chat_type: channel, tid: String(target) },
            msg: Buffer.from(text).toString('base64'),
            type,
        })
    try {
        assert.equal(f.store.layoutVersion, 5)
        const peer = {}
        f.call('EnterGame', { open_id: name + '-peer' }, peer)
        const id = f.tables.get('chat_emoji').find((r) => r.isDefault === 1).id
        assert(achievementCatalogue(f.tables).rules.get(4030009).supported)
        assert(achievementCatalogue(f.tables).rules.get(4030014).supported)
        f.store.transact(f.session.id, 0, (s) => {
            f.store.appendChat(f.session.id, 2, '1', s.world.map_id, {
                msg: Buffer.from('old world text').toString('base64'),
                type: 0,
                player_id: f.session.id,
                time: 1,
            })
            s.chatEmoji = { recent: [id] }
        })
        f.call('EnterGame', { open_id: name }, {})
        assert.equal(world(), 0)
        assert.equal(emoji(), 0)
        assert.equal(rows(), 1)
        assert.throws(() => f.call('AddChat', request(2, 0, '4294967295', 2)), /emoji/i)
        assert.equal(rows(), 1)
        assert.equal(emoji(), 0)
        f.store.transact(
            f.session.id,
            0,
            (s) => {
                s.world.pos = { ...s.world.pos, x: s.world.pos.x + 1 }
            },
            { defer: true, local: true, managedRows: true, movementOnly: () => true },
        )
        const before = structuredClone(state()),
            disk = saved(),
            pending = f.store.pending.get(f.session.id),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync'),
            message = request(2, 0, 'current world text')
        let seen = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === 4030009 && r.count[0] === 1)) {
                seen = true
                throw Error('chat-behavior-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => f.call('AddChat', message), /chat-behavior-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(seen)
        assert.equal(rows(), 1)
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        f.store.db.exec(
            "CREATE TRIGGER fail_chat_behavior BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'chat-behavior-sql'); END",
        )
        try {
            assert.throws(() => f.call('AddChat', message), /chat-behavior-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_chat_behavior')
        }
        assert.equal(rows(), 1)
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        const frames = f.call('AddChat', message)
        assert.equal(world(), 1)
        assert.equal(rows(), 2)
        assert(
            frames.some(
                (p) =>
                    p.id === sync.id &&
                    f.protocol
                        .decode(sync.rsp, p.payload)
                        .achievements.some((r) => r.id === 4030009 && r.count[0] === 1),
            ),
        )
        const count = state().chatBehaviorProgress.world_text
        f.call('AddChat', request(2, 0, '/help'))
        assert.equal(rows(), 2)
        assert.equal(state().chatBehaviorProgress.world_text, count, 'executed GM commands are not chat facts')
        f.call('AddChat', request(0, peer.id, 'private text'))
        assert.equal(state().chatBehaviorProgress.world_text, count)
        f.call('AddChat', request(0, peer.id, String(id), 2))
        assert.equal(emoji(), 1)
        assert.equal(f.store.load(peer.id).state.chatBehaviorProgress, undefined, 'receiving does not count as sending')
        assert.equal(saved().persisted.chatBehaviorProgress.emoji, 1)
        f.call('AchievementReward', { u32: 4030009 })
        f.call('AchievementReward', { u32: 4030014 })
        assert(state().achievements.entries[4030009].claimed)
        assert(state().achievements.entries[4030014].claimed)
        const progress = structuredClone(state().chatBehaviorProgress)
        f.store.close()
        f = fixture(name, file)
        assert.deepEqual(state().chatBehaviorProgress, progress)
        assert(state().achievements.entries[4030014].claimed)
        f.store.transact(f.session.id, 0, (s) => {
            s.chatBehaviorProgress = null
        })
        const prior = rows()
        f.call('AddChat', request(2, 0, 'valid chat with unknown optional statistics'))
        assert.equal(rows(), prior + 1)
        assert.strictEqual(state().chatBehaviorProgress, null)
    } finally {
        f.store.close()
    }
})
