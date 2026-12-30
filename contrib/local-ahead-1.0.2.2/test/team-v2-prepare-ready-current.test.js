import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol } from './team-v2-target-change-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

const notifyId = protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').id
const notices = (packets, reason) =>
    packets
        .filter((packet) => packet.id === notifyId)
        .map((packet) => protocol.decode(protocol.byId.get(notifyId).rsp, packet.payload))
        .filter((notice) => notice.reason === reason)

test('11844/11846 drive the real entrust preparation lifecycle through the production backend', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        p = teams.preparation
    try {
        f.create(2)
        const team = f.room().id
        // Reverse: a member cannot start, and a ready without a preparation
        // cannot be invented.
        assert.throws(
            () => f.call(1, 'TeamV2StartPrepare', { team_id: team }),
            (error) => error.code === ErrorCode.IsNotMatchTeamLeader,
        )
        const begin = f.call(0, 'TeamV2StartPrepare', { team_id: team })
        assert.equal(f.room().state, 2)
        assert.equal(notices(begin, 3).length, 2)
        assert(notices(begin, 3).every((notice) => notice.team.state === 2))
        assert.deepEqual(f.room().ready, [])
        const first = f.call(1, 'TeamV2Prepare', { team_id: team })
        assert.deepEqual(f.room().ready, [f.id(1)])
        assert.equal(notices(first, 4).length, 2)
        const all = f.call(0, 'TeamV2Prepare', { team_id: team })
        assert.equal(f.room().state, 3)
        assert.equal(notices(all, 6).length, 2)
        assert(notices(all, 6).every((notice) => notice.team.state === 3))
        const cancel = f.call(1, 'TeamV2Prepare', { team_id: team, cancel: true })
        assert.equal(f.room().state, 1)
        assert.equal(notices(cancel, 16).length, 2)
        assert.equal(p.get(team).status, 'cancelled')
        // Reverse: ready after cancel is rejected instead of succeeding.
        assert.throws(
            () => f.call(0, 'TeamV2Prepare', { team_id: team }),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        // Full production handoff: both ready, countdown expires, the real
        // entry adapter admits the party into one loading run.
        f.call(0, 'TeamV2StartPrepare', { team_id: team })
        f.call(0, 'TeamV2Prepare', { team_id: team })
        f.call(1, 'TeamV2Prepare', { team_id: team })
        assert.equal(f.room().state, 3)
        f.advance(5)
        p.maintenance(f.now())
        assert.equal(f.room().state, 4)
        assert.equal(p.get(team).status, 'handed_off')
        const run = teams.runs.read(f.room().run_id)
        assert.equal(run.phase, 'loading')
        for (const who of [0, 1]) {
            assert.equal(f.state(who).sharedTeamRun.id, run.id)
            assert.equal(f.state(who).world.map_id, run.map_id)
        }
    } finally {
        f.close()
    }
})

test('CampType 300/400/401 route to their own family tables and arena ready projection', () => {
    const f = targetFixture({ count: 2 })
    try {
        const create = (typ, target) =>
            f.call(0, 'TeamV2CreateTeam', {
                player_id: f.id(0),
                typ,
                target: { dungeon_system_id: target },
                limit: { level: 0 },
            })
        // 400 = KiboDuel Arena PVE: kibo_duel row1 (dungeon 40000).
        create(400, 1)
        assert.equal(f.room().typ, 400)
        assert.equal(f.room().target.dungeon_system_id, 1)
        f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room().id, player_id: f.id(1) })
        f.call(1, 'TeamV2ReplyInviteJoin', { team_id: f.room().id, player_id: f.id(1), is_accept: true })
        const team = f.room().id,
            begin = f.call(0, 'TeamV2StartPrepare', { team_id: team })
        assert.equal(f.room().state, 2)
        assert.equal(notices(begin, 3).length, 2)
        const first = f.call(1, 'TeamV2Prepare', { team_id: team })
        assert.deepEqual(f.room().ready, [f.id(1)])
        assert.equal(notices(first, 4).length, 2)
        const all = f.call(0, 'TeamV2Prepare', { team_id: team })
        assert.equal(f.room().state, 3)
        assert.equal(notices(all, 6).length, 2)
        // The ready projection never fakes the arena TS_PLAY.
        assert.equal(f.room().state, 3)
        // Countdown deadline resets the lobby through maintenance, reason 5.
        f.advance(5)
        const expired = f.game.teamV2.ready.maintenance(f.now())
        assert.equal(f.room().state, 1)
        assert.equal(
            expired.filter((packet) =>
                protocol
                    .decode(protocol.byId.get(notifyId).rsp, packet.payload)
                    .reason === 5,
            ).length > 0,
            true,
        )
        f.call(0, 'TeamV2DismissTeam', { team_id: team })
        assert.equal(f.room(), null)
        // 401 = KiboDuel Arena PVP: kibo_duel_pvp row1 (dungeon 50000).
        create(401, 1)
        assert.equal(f.room().typ, 401)
        f.call(0, 'TeamV2DismissTeam', { team_id: f.room().id })
        // 300 = NestCoop: the family table exists but has 0 rows in 1.0.2.2,
        // so the target is a real configuration error, not "not implemented".
        assert.throws(
            () => create(300, 1),
            (error) => error.code === ErrorCode.DungeonConfNotExist,
        )
        // Cross-family ids never fall back to another campaign's dungeon.
        assert.throws(
            () => create(400, 10101),
            (error) => error.code === ErrorCode.DungeonConfNotExist,
        )
        assert.throws(
            () => create(101, 1),
            (error) => error.code === ErrorCode.DungeonConfNotExist,
        )
    } finally {
        f.close()
    }
})
