import test from 'node:test'
import assert from 'node:assert/strict'
import { ErrorCode } from '../src/error-codes.js'
import { targetFixture } from './team-v2-target-change-fixture.js'

// 11845 TeamV2CancelChangeTargetReq: captain withdraws the pending target
// proposal. The proposal ledger is the authority; the room projection and the
// outcome notice (reason14 FSM_CHANGE_FAIL) must be cleared for every member.
test('current11845 cancels a pending TeamV2 target proposal for the captain without changing the target', () => {
    const f = targetFixture()
    try {
        f.create()
        const initial = f.room()
        f.propose()
        assert.equal(f.room().change_target.dungeon_system_id, 10201)
        const packets = f.call(0, 'TeamV2CancelChangeTarget', { team_id: initial.id })
        assert(packets.some((packet) => packet.id === 11823))
        const room = f.room()
        assert.equal(room.target.dungeon_system_id, 10101)
        assert.equal(room.change_target, undefined)
        assert.equal(room.change_vote, undefined)
        assert.equal(room.change_vote_time, undefined)
        const proposal = f.store.db
            .prepare('SELECT * FROM team_v2_target_changes WHERE team_id=?')
            .get(room.id)
        assert.equal(JSON.parse(proposal.payload).status, 'cancelled')
        for (const who of [0, 1, 2]) {
            assert.equal(f.models.get(f.id(who)).dialog, null)
            assert.equal(f.models.get(f.id(who)).outcome.reason, 14)
            assert.equal(f.state(who).entrust.run, undefined)
        }
    } finally {
        f.close()
    }
})

test('current11845 with no pending proposal is an idempotent no-op, not a fabricated outcome', () => {
    const f = targetFixture({ count: 2 })
    try {
        f.create()
        const before = f.room()
        const packets = f.call(0, 'TeamV2CancelChangeTarget', { team_id: before.id })
        assert.equal(packets.filter((packet) => packet.id === 11823).length, 0)
        const after = f.room()
        assert.equal(after.revision, before.revision)
        assert.equal(after.target.dungeon_system_id, before.target.dungeon_system_id)
    } finally {
        f.close()
    }
})

test('current11845 rejects non-captain callers and unknown teams', () => {
    const f = targetFixture({ count: 2 })
    try {
        f.create()
        f.propose()
        assert.throws(
            () => f.call(1, 'TeamV2CancelChangeTarget', { team_id: f.room().id }),
            (error) => error.code === ErrorCode.IsNotMatchTeamLeader,
        )
        assert.throws(
            () => f.call(0, 'TeamV2CancelChangeTarget', { team_id: f.room().id + 999 }),
            (error) => error.code === ErrorCode.TeamNotExists,
        )
        // 非队长失败不得改动提案；队长随后仍能正常取消。
        assert.equal(f.room().change_target.dungeon_system_id, 10201)
        f.call(0, 'TeamV2CancelChangeTarget', { team_id: f.room().id })
        assert.equal(f.room().change_target, undefined)
    } finally {
        f.close()
    }
})
