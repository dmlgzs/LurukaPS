import test from 'node:test'
import assert from 'node:assert/strict'
import { targetFixture, protocol, tables } from './team-v2-target-change-fixture.js'
import { compileSharedTeamTarget } from '../src/team-v2-run-target.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { ErrorCode } from '../src/error-codes.js'

// One target/pair;mutually exclusive leave,kick,dismiss need distinct runs.
// No dungeon/actor matrix or story/prerequisite replay.
test('current membership exits retire scenes before removal and preserve offline receipts without admitting stale leases', () => {
    const f = targetFixture({ count: 2 }),
        teams = f.game.teamV2,
        runs = teams.runs,
        p = teams.preparation,
        decode = (packet) => protocol.decode(protocol.byId.get(packet.id).rsp, packet.payload),
        name = (packet) => protocol.byId.get(packet.id).name,
        room = () => f.room(),
        state = (who) => f.state(who),
        context = (who) => ({
            id: f.id(who),
            state: state(who),
            tables,
            now: f.now(),
            combatSessionId: f.sessions[who].token,
        }),
        open = () => {
            f.create()
            const id = room().id
            f.call(0, 'TeamV2StartPrepare', { team_id: id })
            for (const who of [0, 1]) f.call(who, 'TeamV2Prepare', { team_id: id, cancel: false })
            f.advance(5)
            p.maintenance(f.now())
            const run = runs.read(room().run_id),
                compiled = compileSharedTeamTarget(tables, room())
            for (const who of [0, 1]) f.call(who, 'MultiCampaignPlayerLoadFinish')
            f.call(0, 'WorldObjInteract', {
                objs: [
                    {
                        obj: {
                            obj_id: compiled.stages[0].row.id,
                            complete: true,
                            state_data: { complete: true, step: 1 },
                        },
                    },
                ],
            })
            return { id, runId: run.id, compiled }
        },
        kick = (id, player = f.id(0)) =>
            f.call(0, 'TeamV2KickoutMember', { team_id: id, player_id: player, target_player: f.id(1) }),
        returns = () => [0, 1].map((who) => structuredClone(state(who).entrust.run.return_world)),
        atReturn = (who, destination) =>
            assert.deepEqual(
                Object.fromEntries(Object.keys(destination).map((key) => [key, state(who).world[key]])),
                destination,
            )
    try {
        assert.equal(teams.backend, null)
        teams.backend = { startPrepare: (c, r) => p.startPrepare(c, r), prepare: (c, r, q) => p.prepare(c, r, q) }
        f.create()
        const preparationRoom = room().id
        f.call(0, 'TeamV2StartPrepare', { team_id: preparationRoom })
        const cancelled = f.call(1, 'TeamV2LeaveTeam', { team_id: preparationRoom })
        assert.equal(p.get(preparationRoom).status, 'cancelled')
        assert.equal(room().state, 1)
        assert(!cancelled.some((packet) => name(packet) === 'CSProtoWorldMapSync'))
        f.call(0, 'TeamV2DismissTeam', { team_id: preparationRoom })

        const a = open(),
            aReturn = returns(),
            aRun = () => runs.read(a.runId)
        assert.throws(
            () => f.call(1, 'TeamV2KickoutMember', { team_id: a.id, player_id: f.id(1), target_player: f.id(0) }),
            (error) => error.code === ErrorCode.IsNotMatchTeamLeader,
        )
        assert(
            !teams.loginSnapshots(context(1)).some((row) => row.name === 'CSProtoTeamV2MemberLeaveNotify'),
            'Historical receipts must not clear a currently joined team',
        )
        f.call(1, 'TeamV2LeaveTeam', { team_id: a.id })
        atReturn(1, aReturn[1])
        assert.equal(teams.roomFor(f.id(1)), null)
        assert.equal(aRun().members.length, 2)
        assert.equal(room().members.length, 1)
        assert.equal(aRun().departures[f.id(1)].reason, 'quit')
        assert.equal(runs.requireScene(context(0)).run.id, a.runId)
        const originalRoomFor = teams.roomFor.bind(teams),
            validRoom = structuredClone(room())
        try {
            teams.roomFor = (id) =>
                id === f.id(0)
                    ? {
                          ...validRoom,
                          members: validRoom.members.map((member) => ({ ...member, lease: member.lease + 1 })),
                      }
                    : originalRoomFor(id)
            assert.throws(
                () => runs.requireScene(context(0)),
                (error) => error.code === ErrorCode.TeamTargetChanged,
            )
        } finally {
            teams.roomFor = originalRoomFor
        }
        const enemy = ((3n << 56n) | BigInt(a.compiled.stages[1].row.id)).toString(),
            hp = aRun().encounter.entities[enemy].hp
        f.call(0, 'BattleInfoReduce', {
            base_time: String(f.now() * 1000 + 20),
            uint64_dic: [currentMapFormation(state(0)).control.guid, enemy],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -1, dmg_inc_id: 1 } }],
        })
        assert.equal(aRun().encounter.entities[enemy].hp, hp - 1)
        f.store.transact(f.id(1), 0, (s) => {
            s.world.pos.x += 11
        })
        const moved = structuredClone(state(1).world)
        f.call(1, 'TeamV2LeaveTeam', { team_id: a.id })
        kick(a.id)
        assert.deepEqual(state(1).world, moved, 'A repeat cannot return the account a second time')
        f.call(0, 'TeamV2DismissTeam', { team_id: a.id })
        assert.equal(aRun().phase, 'closed')
        atReturn(0, aReturn[0])

        const b = open(),
            bReturn = returns(),
            bRun = () => runs.read(b.runId),
            hash = bRun().members.find((member) => member.id === f.id(1)).admission_connection_hash
        f.sessions[1].entered = false // Observed offline,not a forged admission key.
        const kicked = kick(b.id)
        assert.equal(teams.roomFor(f.id(1)), null)
        assert.equal(state(1).sharedTeamRun, undefined)
        atReturn(1, bReturn[1])
        assert.equal(bRun().members.find((member) => member.id === f.id(1)).admission_connection_hash, hash)
        const member = kicked
            .filter((packet) => name(packet) === 'CSProtoTeamV2MemberUpdateNotify')
            .map(decode)
            .find((value) => value.member.player_id === f.id(1) && value.reason === 5)
        assert.equal(
            member.member.online,
            false,
            'Forced cleanup must not report an offline target as an entered caller',
        )
        const replay = teams.loginSnapshots(context(1))
        assert(
            replay.some(
                (row) =>
                    row.name === 'CSProtoTeamV2MemberLeaveNotify' &&
                    row.value.team_id === b.id &&
                    row.value.reason === 2,
            ),
        )
        assert.throws(
            () => kick(b.id, f.id(1)),
            (error) => error.code === ErrorCode.ReqParamsError,
        )
        kick(b.id)
        f.call(0, 'TeamV2DismissTeam', { team_id: b.id })
        assert.equal(bRun().phase, 'closed')
        f.sessions[1].entered = true

        const c = open(),
            cReturn = returns(),
            cRun = () => runs.read(c.runId),
            before = structuredClone(cRun()),
            profiles = [0, 1].map((who) => structuredClone(state(who))),
            beforeRoom = structuredClone(room()),
            originalPacket = f.game.packet
        let afterReturns = false
        try {
            f.game.packet = function (message, value, ...rest) {
                if (message === 'CSProtoTeamV2MemberLeaveNotify' && value.reason === 3 && value.player_id === f.id(1)) {
                    afterReturns = cRun().phase === 'closed' && teams.getRoom(c.id).state === 1
                    throw Error('injected-dismiss-output')
                }
                return originalPacket.call(this, message, value, ...rest)
            }
            assert.throws(() => f.call(0, 'TeamV2DismissTeam', { team_id: c.id }), /injected-dismiss-output/)
        } finally {
            f.game.packet = originalPacket
        }
        assert(afterReturns)
        assert.deepEqual(cRun(), before)
        assert.deepEqual(
            [0, 1].map((who) => state(who)),
            profiles,
        )
        assert.deepEqual(room(), beforeRoom)
        assert.equal(
            f.store.db.prepare('SELECT count(*) AS n FROM team_v2_room_receipts WHERE team_id=?').get(Number(c.id)).n,
            0,
        )
        const dismissed = f.call(0, 'TeamV2DismissTeam', { team_id: c.id })
        assert.equal(cRun().phase, 'closed')
        assert(
            !dismissed.some((packet) => name(packet) === 'SCProtoControlChangeByAddNtf'),
            'A dissolving party must not grant a transient new NPC controller',
        )
        for (const who of [0, 1]) {
            assert.equal(teams.roomFor(f.id(who)), null)
            assert.equal(state(who).sharedTeamRun, undefined)
            atReturn(who, cReturn[who])
            const own = dismissed.filter((packet) => (packet.recipient ?? f.id(0)) === f.id(who)),
                returned = own.findIndex(
                    (packet) => name(packet) === 'CSProtoWorldMapSync' && decode(packet).map_id === cReturn[who].map_id,
                ),
                left = own.findIndex(
                    (packet) =>
                        name(packet) === 'CSProtoTeamV2MemberLeaveNotify' && decode(packet).player_id === f.id(who),
                )
            assert(returned >= 0 && left > returned, 'Return the scene before the client clears its cached team')
        }
        f.call(0, 'TeamV2DismissTeam', { team_id: c.id })
        assert.throws(
            () => f.call(1, 'TeamV2DismissTeam', { team_id: c.id }),
            (error) => error.code === ErrorCode.IsNotMatchTeamLeader,
        )
        assert(
            teams
                .loginSnapshots(context(1))
                .some(
                    (row) =>
                        row.name === 'CSProtoTeamV2MemberLeaveNotify' &&
                        row.value.team_id === c.id &&
                        row.value.reason === 3,
                ),
        )
        f.create()
        assert(!teams.loginSnapshots(context(1)).some((row) => row.name === 'CSProtoTeamV2MemberLeaveNotify'))
        f.call(0, 'TeamV2DismissTeam', { team_id: room().id })
    } finally {
        teams.backend = null
        f.close()
    }
})
