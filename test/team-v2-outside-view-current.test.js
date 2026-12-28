import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol, tables } from './team-v2-target-change-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('a scene departure projects normal team state only to that receiver while PLAY authority and the peer view stay active', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        context = (who) => ({
            id: f.id(who),
            state: f.state(who),
            tables,
            now: f.now(),
            combatSessionId: f.sessions[who].token,
        }),
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        update = protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').id
    try {
        assert.equal(teams.backend, null)
        teams.backend = {
            startPrepare: (c, r) => teams.preparation.startPrepare(c, r),
            prepare: (c, r, q) => teams.preparation.prepare(c, r, q),
        }
        f.create()
        f.call(0, 'TeamV2StartPrepare', { team_id: f.room().id })
        for (const who of [0, 1]) f.call(who, 'TeamV2Prepare', { team_id: f.room().id, cancel: false })
        f.advance(5)
        teams.preparation.maintenance(f.now())
        const runId = f.room().run_id,
            quit = f.call(0, 'CampaignQuit'),
            canonical = structuredClone(f.room()),
            full = (who) =>
                quit
                    .filter((packet) => packet.id === update && (packet.recipient ?? f.id(0)) === f.id(who))
                    .map(decode)
                    .find((notice) => notice.reason === 0)
        assert.equal(canonical.state, 4)
        assert.equal(canonical.members.find((member) => member.id === f.id(0)).play, false)
        assert.equal(canonical.members.find((member) => member.id === f.id(1)).play, true)
        assert.equal(full(0).team.state, 1, 'UpdateSTeam state1 selects normal behaviour2,not loading5')
        assert.equal(full(0).team.play, undefined)
        assert.deepEqual(full(0).team.prepare, [])
        assert.equal(full(1).team.state, 4)
        assert.equal(full(1).team.play.map_id, teams.runs.read(runId).map_id)
        const login = teams.loginSnapshots(context(0)).find((row) => row.name === 'CSProtoTeamV2TeamUpdateNotify')
            .value.team
        assert.equal(login.state, 1)
        assert.equal(login.play, undefined)
        assert.equal(login.start_time, undefined)
        assert.equal(login.pre_start_time, undefined)
        assert.equal(teams.snapshot(context(1), f.room()).state, 4)
        assert.deepEqual(f.room(), canonical, 'Projection must never modify canonical room permissions')
        const renamed = Buffer.from('大厅成员').toString('base64')
        f.store.transact(f.id(0), 0, (state) => {
            state.player.basic_info.name = renamed
        })
        const originalRead = f.store.read
        let peerReads = 0,
            changed
        try {
            f.store.read = function (id, ...args) {
                if (id === f.id(1)) peerReads++
                return originalRead.call(this, id, ...args)
            }
            changed = f.call(0, 'WorldTimeSync', { world_time: 123 })
        } finally {
            f.store.read = originalRead
        }
        assert(peerReads <= 1, 'One per-recipient publication must not repeatedly parse the peer profile')
        const changes = (who) =>
            changed
                .filter((packet) => packet.id === update && (packet.recipient ?? f.id(0)) === f.id(who))
                .map(decode)
                .find((notice) => notice.reason === 0)
        assert.equal(changes(0).team.state, 1)
        assert.equal(changes(1).team.state, 4)
        assert.equal(
            changes(1).team.member_list.find((member) => member.player_id === f.id(0)).data.name,
            '大厅成员',
            'Outside member preview changes must remain visible without changing scene authority',
        )
        assert.equal(f.room().state, 4)
        assert.throws(
            () => f.call(0, 'TeamV2StartPrepare', { team_id: f.room().id }),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        assert.throws(
            () => f.call(0, 'TeamV2StartChangeTarget', { team_id: f.room().id, target: { dungeon_system_id: 10102 } }),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        assert.equal(teams.runs.requireScene(context(1)).run.id, runId)
        assert.throws(
            () => teams.runs.requireScene(context(0)),
            (error) => error.code === ErrorCode.TeamWaitStateSync,
        )
        f.call(0, 'TeamV2DismissTeam', { team_id: f.room().id })
        assert.equal(teams.runs.read(runId).phase, 'closed')
        assert.equal(teams.roomFor(f.id(0)), null)
        assert.equal(teams.roomFor(f.id(1)), null)
    } finally {
        teams.backend = null
        f.close()
    }
})
