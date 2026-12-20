import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import {
    chatSpecialMemeRule,
    chatSpecialMemeValue,
    recordAcceptedSpecialMeme,
} from '../src/chat-special-meme-progress.js'
import { prepareChatEmojiUse, prepareChatEmojiUseDetails } from '../src/chat-emoji.js'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { achievementCatalogue, notifyAchievements } from '../src/achievements.js'
import { acceptAchievementSources } from '../src/dirty-rows.js'

test('current16025 uses the nine Caiji emoji, current friendship and distinct accepted private recipients without reading history', () => {
    const tables = new Tables(configuration().tables),
        state = { player: { basic_info: { id: 1 } }, friends: [2, 3] },
        c = { tables, state, id: 1 },
        info = (order, type = 2) => ({ order, type, player_id: 1 }),
        value = () => chatSpecialMemeValue(tables, state, [16025, 5])
    assert(chatSpecialMemeRule(tables, [16025, 5]))
    assert.equal(tables.get('chat_emoji').filter((r) => r.groupId === 3).length, 9)
    const prepared = prepareChatEmojiUseDetails(tables, state, Buffer.from('101'))
    assert.equal(prepared.id, 101)
    assert.deepEqual(
        prepareChatEmojiUse(tables, state, Buffer.from('101')),
        prepared.sync,
        'existing snapshot API is retained',
    )
    state.chatEmoji = { recent: [101, 102] }
    assert.equal(value(), 0, 'recent selections and friend membership are not successful sends')
    recordAcceptedSpecialMeme(c, 2, 2, info(1), 101)
    recordAcceptedSpecialMeme(c, 0, 2, info(2, 0), 101)
    recordAcceptedSpecialMeme(c, 0, 2, info(3), 201)
    recordAcceptedSpecialMeme(c, 0, 4, info(4), 101)
    assert.equal(value(), 0, 'world, ordinary text, Gululu and non-friends are excluded')
    assert(recordAcceptedSpecialMeme(c, 0, 2, info(5), 101))
    assert.equal(value(), 1)
    const saved = state.chatSpecialMemeProgress
    assert.equal(recordAcceptedSpecialMeme(c, 0, 2, info(6), 102), false)
    assert.strictEqual(state.chatSpecialMemeProgress, saved, 'same friend never adds writes to this counter')
    assert.equal(
        recordAcceptedSpecialMeme(c, 0, 3, info(5), 101),
        false,
        'old native SQL order cannot add a different recipient',
    )
    assert(recordAcceptedSpecialMeme(c, 0, 3, info(7), 101))
    state.friends = []
    assert.equal(value(), 2, 'deleting a friend does not undo a past successful send')
    state.chatSpecialMemeProgress = null
    assert.equal(value(), null)
    assert.equal(recordAcceptedSpecialMeme(c, 0, 3, info(8), 101), false)
    assert.strictEqual(state.chatSpecialMemeProgress, null, 'unknown statistics are preserved')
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
test('file v5 real9933 counts only sender and distinct friends, keeps current emoji wire data and rolls back fifth-recipient failures', () => {
    const name = 'chat-special-meme-current',
        dir = fs.mkdtempSync(fileURLToPath(new URL('../../work/chat-special-meme-', import.meta.url))),
        file = dir + '/private.sqlite',
        goal = 4030016
    let f = fixture(name, file)
    const state = (session = f.session) => f.store.load(session.id).state,
        value = (session = f.session) => chatSpecialMemeValue(f.tables, state(session), [16025, 5]),
        saved = () => committedPlayer(f.store, f.session.id),
        sqlCount = () => f.store.db.prepare('select count(*) as n from chat_messages').get().n,
        request = (peer, emoji = '101', type = 2) => ({
            target: { chat_type: 0, tid: String(peer.id) },
            msg: Buffer.from(emoji).toString('base64'),
            type,
        }),
        friend = (applicant, owner) => {
            f.call('OpFriend', { optype: 2, op: 1, id: owner.id }, applicant)
            f.call('OpFriend', { optype: 1, op: 1, id: applicant.id }, owner)
        }
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert.equal(f.protocol.byName.get('CSProtoAddChat').id, 9933)
        assert.equal(f.protocol.byName.get('CSProtoChatListSync').id, 9930)
        assert(achievementCatalogue(f.tables).rules.get(goal).supported)
        const b = {},
            c = {}
        f.call('EnterGame', { open_id: name + '-b' }, b)
        f.call('EnterGame', { open_id: name + '-c' }, c)
        f.call('AddChat', request(b))
        assert.equal(value(), 0, 'a successful private message to a stranger is still not a friend send')
        f.call('OpFriend', { optype: 2, op: 1, id: b.id })
        f.call('AddChat', request(b))
        assert.equal(value(), 0, 'an unaccepted friend application is not friendship')
        f.call('OpFriend', { optype: 1, op: 1, id: f.session.id }, b)
        const packets = f.call('AddChat', request(b)),
            emojiSync = f.protocol.byName.get('CSProtoChatEmojiSync'),
            synced = f.protocol.decode(emojiSync.rsp, packets.find((p) => p.id === emojiSync.id).payload)
        assert.equal(value(), 1)
        assert.equal(value(b), 0, 'the receiver has not sent this message')
        assert.equal(synced.lately_collects[0], 101)
        assert.equal(synced.id, undefined, 'validated emoji identity stays internal rather than becoming a wire field')
        f.call('AddChat', request(b, '102'))
        f.call('AddChat', request(b, '201'))
        f.call('AddChat', request(b, '101', 0))
        assert.equal(value(), 1)
        const old = structuredClone(state()),
            oldCount = sqlCount()
        assert.throws(() => f.call('AddChat', request(b, '99999999')), /Unknown chat emoji/)
        assert.deepEqual(state(), old)
        assert.equal(sqlCount(), oldCount)
        const live = structuredClone(state()),
            context = { state: live, tables: f.tables, now: 1800000000, pushBefore() {} },
            behavior = live.chatBehaviorProgress,
            meme = live.chatSpecialMemeProgress
        let reads = 0
        Object.defineProperty(live, 'chatBehaviorProgress', {
            configurable: true,
            enumerable: true,
            get() {
                reads++
                return behavior
            },
        })
        Object.defineProperty(live, 'chatSpecialMemeProgress', {
            configurable: true,
            enumerable: true,
            get() {
                reads++
                return meme
            },
        })
        acceptAchievementSources(live, f.tables, context.now, new Map())
        notifyAchievements(context, [], true)
        assert.equal(reads, 0, 'unrelated warm combat does not evaluate unfinished ordinary-only chat sources')
        f.call('OpFriend', { optype: 1, op: 2, id: b.id })
        assert.equal(value(), 1)
        friend(f.session, b)
        f.call('AddChat', request(b))
        assert.equal(value(), 1, 'removal and acceptance do not turn the same recipient into a new one')
        friend(c, f.session)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted four-recipient milestone checkpoint; no real chat history or friend list is fabricated.
            s.chatSpecialMemeProgress = { ...s.chatSpecialMemeProgress, peers: [b.id, 100001, 100002, 100003] }
        })
        const before = structuredClone(state()),
            disk = saved(),
            pending = f.store.pending.get(f.session.id),
            count = sqlCount(),
            encode = f.protocol.encode,
            sync = f.protocol.byName.get('CSProtoAchievementSync')
        let seen = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === goal && r.count[0] === 5)) {
                seen = true
                throw Error('special-meme-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => f.call('AddChat', request(c)), /special-meme-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(seen)
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.equal(sqlCount(), count)
        f.store.db.exec(
            "CREATE TRIGGER fail_meme BEFORE UPDATE ON players BEGIN SELECT RAISE(ABORT,'special-meme-sql'); END",
        )
        try {
            assert.throws(() => f.call('AddChat', request(c)), /special-meme-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_meme')
        }
        assert.deepEqual(state(), before)
        assert.deepEqual(saved(), disk)
        assert.equal(sqlCount(), count)
        f.call('AddChat', request(c))
        assert.equal(value(), 5)
        assert.equal(saved().persisted.chatSpecialMemeProgress.peers.length, 5)
        f.call('AchievementReward', { u32: goal })
        assert(state().achievements.entries[goal].claimed)
        f.store.close()
        f = fixture(name, file)
        assert.equal(value(), 5)
        assert(state().achievements.entries[goal].claimed)
        const persisted = saved().persisted.chatSpecialMemeProgress
        assert.equal(persisted.peers.length, 5)
        f.call('AddChat', request(b))
        assert.deepEqual(
            state().chatSpecialMemeProgress,
            persisted,
            'completed target does not append an unbounded history',
        )
    } finally {
        f.store.close()
    }
})
