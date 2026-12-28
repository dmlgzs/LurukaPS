import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import {
    friendAcquisitionRule,
    friendAcquisitionValue,
    recordAcceptedFriendAdditions,
} from '../src/friend-acquisition-progress.js'
import { petModelFixture } from './pet-model-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { achievementCatalogue } from '../src/achievements.js'

test('approved15088A counts new distinct accepted friends, retains removals and shares its value within one observation pass', () => {
    const tables = new Tables(configuration().tables),
        state = { player: { basic_info: { id: 1 } }, friends: [2, 3] },
        c = { tables, state, id: 1 },
        value = (n = 10, facts) => friendAcquisitionValue(tables, state, [15088, n], facts)
    assert(friendAcquisitionRule(tables, [15088, 10]))
    assert.equal(value(), 0, 'a current roster is not proof of a new accepted addition')
    assert(recordAcceptedFriendAdditions(c, [2, 3, 2]))
    assert.equal(value(), 2, 'a batch counts each different peer once')
    const accepted = state.friendAcquisitionProgress
    state.friends = []
    assert.equal(value(), 2)
    state.friends = [2]
    assert.equal(recordAcceptedFriendAdditions(c, [2]), false)
    assert.strictEqual(state.friendAcquisitionProgress, accepted, 're-adding a peer does not rewrite the counter')
    assert.equal(recordAcceptedFriendAdditions(c, [4]), false, 'the source must have actually established the relation')
    let reads = 0
    Object.defineProperty(state, 'friendAcquisitionProgress', {
        configurable: true,
        get() {
            reads++
            return accepted
        },
    })
    const facts = new Map()
    assert.equal(value(1, facts), 1)
    assert.equal(value(10, facts), 2)
    assert.equal(reads, 1, 'two current thresholds share one owned-set validation per observation')
    Object.defineProperty(state, 'friendAcquisitionProgress', { configurable: true, writable: true, value: null })
    assert.equal(value(), null)
    assert.equal(recordAcceptedFriendAdditions(c, [2]), false)
    assert.strictEqual(state.friendAcquisitionProgress, null)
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
test('file v5 real6231 updates both owners, rolls back both milestone ledgers and persists claims without reconstructing history', () => {
    const name = 'friend-acquisition-current',
        directory = fs.mkdtempSync(fileURLToPath(new URL('../../work/friend-acquisition-', import.meta.url))),
        file = directory + '/private.sqlite',
        first = 4030011,
        ten = 4030012
    let f = fixture(name, file)
    const state = (session = f.session) => f.store.load(session.id).state,
        count = (session = f.session) => friendAcquisitionValue(f.tables, state(session), [15088, 10]),
        disk = (session = f.session) => committedPlayer(f.store, session.id),
        op = (who, optype, operation, peer) => f.call('OpFriend', { optype, op: operation, id: peer.id }, who),
        add = (a, b) => {
            op(a, 2, 1, b)
            return op(b, 1, 1, a)
        }
    try {
        assert.equal(f.store.layoutVersion, 5)
        assert(achievementCatalogue(f.tables).rules.get(first).supported)
        assert(achievementCatalogue(f.tables).rules.get(ten).supported)
        const b = {},
            c = {}
        f.call('EnterGame', { open_id: name + '-b' }, b)
        f.call('EnterGame', { open_id: name + '-c' }, c)
        op(f.session, 2, 1, b)
        assert.equal(count(), 0)
        assert.equal(count(b), 0, 'pending requests do not count for either owner')
        op(b, 2, 2, f.session)
        assert.equal(count(), 0)
        assert.equal(count(b), 0, 'rejecting an application does not count')
        const initial = add(f.session, b)
        assert.equal(count(), 1)
        assert.equal(count(b), 1)
        assert.deepEqual(state().friendAcquisitionProgress.peers, [b.id])
        assert.deepEqual(state(b).friendAcquisitionProgress.peers, [f.session.id])
        const sync = f.protocol.byName.get('CSProtoAchievementSync'),
            finish = f.protocol.byName.get('CSProtoAchievementFinishNotice'),
            decoded = (packets, id, recipient) =>
                packets.filter((p) => p.id === id && (p.recipient ?? b.id) === recipient)
        assert(
            decoded(initial, sync.id, f.session.id).some((p) =>
                f.protocol.decode(sync.rsp, p.payload).achievements.some((r) => r.id === first && r.count[0] === 1),
            ),
        )
        assert(
            decoded(initial, sync.id, b.id).some((p) =>
                f.protocol.decode(sync.rsp, p.payload).achievements.some((r) => r.id === first && r.count[0] === 1),
            ),
        )
        assert(
            decoded(initial, finish.id, f.session.id).some(
                (p) => f.protocol.decode(finish.rsp, p.payload).id === first,
            ),
        )
        assert(decoded(initial, finish.id, b.id).some((p) => f.protocol.decode(finish.rsp, p.payload).id === first))
        const oldA = structuredClone(state().friendAcquisitionProgress),
            oldB = structuredClone(state(b).friendAcquisitionProgress)
        op(f.session, 1, 2, b)
        assert.equal(count(), 1)
        assert.equal(count(b), 1)
        add(f.session, b)
        assert.deepEqual(state().friendAcquisitionProgress, oldA)
        assert.deepEqual(state(b).friendAcquisitionProgress, oldB)
        assert.throws(() => op(f.session, 1, 1, b), /Already friends|No incoming friend application/)
        assert.equal(count(), 1)
        f.store.transact(f.session.id, 0, (s) => {
            // Trusted near-ten history checkpoint, not a production backfill from the current roster.
            s.friendAcquisitionProgress = {
                ...s.friendAcquisitionProgress,
                peers: [b.id, ...Array.from({ length: 8 }, (_, i) => 100001 + i)],
            }
        })
        f.store.transact(c.id, 0, (s) => {
            s.friendAcquisitionProgress = {
                version: 1,
                owner_id: c.id,
                peers: Array.from({ length: 9 }, (_, i) => 100101 + i),
            }
        })
        op(c, 2, 1, f.session)
        assert.equal(count(), 9)
        assert.equal(count(c), 9)
        const beforeA = structuredClone(state()),
            beforeC = structuredClone(state(c)),
            diskA = disk(),
            diskC = disk(c),
            pendingA = f.store.pending.get(f.session.id),
            pendingC = f.store.pending.get(c.id),
            encode = f.protocol.encode
        let seen = false
        f.protocol.encode = function (type, data, ...args) {
            if (type === sync.rsp && data.achievements.some((r) => r.id === ten && r.count[0] === 10)) {
                seen = true
                throw Error('friend-acquisition-codec')
            }
            return encode.call(this, type, data, ...args)
        }
        try {
            assert.throws(() => op(f.session, 1, 1, c), /friend-acquisition-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert(seen)
        assert.deepEqual(state(), beforeA)
        assert.deepEqual(state(c), beforeC)
        assert.deepEqual(disk(), diskA)
        assert.deepEqual(disk(c), diskC)
        assert.strictEqual(f.store.pending.get(f.session.id), pendingA)
        assert.strictEqual(f.store.pending.get(c.id), pendingC)
        f.store.db.exec(
            `CREATE TRIGGER fail_friend_counter BEFORE UPDATE ON players WHEN NEW.account_id=${c.id} BEGIN SELECT RAISE(ABORT,'friend-acquisition-sql'); END`,
        )
        try {
            assert.throws(() => op(f.session, 1, 1, c), /friend-acquisition-sql/)
        } finally {
            f.store.db.exec('DROP TRIGGER fail_friend_counter')
        }
        assert.deepEqual(state(), beforeA)
        assert.deepEqual(state(c), beforeC)
        assert.deepEqual(disk(), diskA)
        assert.deepEqual(disk(c), diskC)
        const complete = op(f.session, 1, 1, c)
        assert.equal(count(), 10)
        assert.equal(count(c), 10)
        assert.equal(disk().persisted.friendAcquisitionProgress.peers.length, 10)
        assert.equal(disk(c).persisted.friendAcquisitionProgress.peers.length, 10)
        const routed = complete.filter(
            (p) =>
                p.id === sync.id &&
                f.protocol.decode(sync.rsp, p.payload).achievements.some((r) => r.id === ten && r.count[0] === 10),
        )
        assert(
            routed.some((p) => !p.recipient),
            'dispatch owner receives its ordinary observer update',
        )
        assert(
            routed.some((p) => p.recipient === c.id),
            'edited peer receives a separately routed update in the same transaction',
        )
        f.call('AchievementReward', { u32: ten })
        f.call('AchievementReward', { u32: ten }, c)
        op(f.session, 1, 2, c)
        assert.equal(count(), 10)
        assert.equal(count(c), 10)
        const aProgress = structuredClone(state().friendAcquisitionProgress),
            cProgress = structuredClone(state(c).friendAcquisitionProgress)
        add(c, f.session)
        assert.deepEqual(state().friendAcquisitionProgress, aProgress)
        assert.deepEqual(state(c).friendAcquisitionProgress, cProgress)
        f.store.close()
        f = fixture(name, file)
        assert.equal(count(), 10)
        assert.equal(count(c), 10)
        assert(state().achievements.entries[ten].claimed)
        assert(state(c).achievements.entries[ten].claimed)
    } finally {
        f.store.close()
    }
})
