import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const ms = (now) => {
    ensure(uint(now), 'Malformed TeamV2 ready clock', ErrorCode.GameConfig)
    return now * 1000
}
// Team.proto TeamV2UpdateReason: FSM_PREPARE=3, PREPARE=4, FSM_NORMAL=5,
// FSM_PRE_START=6, FSM_CAMCEL_PREPARE=16.
const READY_REASON = Object.freeze({ begin: 3, ready: 4, normal: 5, countdown: 6, cancel: 16 })

/**
 * Lobby ready projection for the families without a shared-run authority
 * (NestCoop 300, KiboDuel Arena PVE/PVP 400/401).
 *
 * Client authority (1.0.2.2 Lua):
 *   modulePlayerReady.lua calls C_PetDuelArenaManager.ReqTeamV2Prepare(true/false)
 *   for the local player only; ProtoEnum TeamV2State is
 *   TS_NORMAL=1, TS_PREPARE=2, TS_PRE_START=3, TS_PLAY=4.
 *
 * This keeps the real 2/3 states and the per-member ready list. It never
 * enters TS_PLAY or a battle by itself: those families' arena/nest authority
 * owns the start, and this server has none. Deadlines reuse the current
 * client-driven MULIT_PREPARE_TIME / MULIT_START_TIME.
 */
export class TeamV2Ready {
    constructor(teams) {
        this.teams = teams
        this.db = teams.db
        this.db.exec(`CREATE TABLE IF NOT EXISTS team_v2_ready_deadlines(
            team_id INTEGER PRIMARY KEY, deadline_ms INTEGER NOT NULL
        ); CREATE INDEX IF NOT EXISTS team_v2_ready_due ON team_v2_ready_deadlines(deadline_ms);`)
    }
    durations() {
        return this.teams.preparation.durations()
    }
    deadline(teamId) {
        return this.db.prepare('SELECT deadline_ms FROM team_v2_ready_deadlines WHERE team_id=?').get(Number(teamId))
            ?.deadline_ms
    }
    set(teamId, value) {
        this.teams.requireTransaction()
        ensure(Number.isSafeInteger(value) && value >= 0, 'Invalid TeamV2 ready deadline', ErrorCode.GameConfig)
        this.db
            .prepare(
                'INSERT INTO team_v2_ready_deadlines(team_id,deadline_ms)VALUES(?,?)ON CONFLICT(team_id)DO UPDATE SET deadline_ms=excluded.deadline_ms',
            )
            .run(Number(teamId), value)
    }
    clear(teamId) {
        this.db.prepare('DELETE FROM team_v2_ready_deadlines WHERE team_id=?').run(Number(teamId))
    }
    startPrepare(c, room) {
        this.teams.requireTransaction()
        ensure(c.id === room.captain, 'Only captain may start TeamV2 preparation', ErrorCode.IsNotMatchTeamLeader)
        // A retry only re-publishes; it must not extend the current window.
        if ([2, 3].includes(room.state)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: room.state === 2 ? READY_REASON.begin : READY_REASON.countdown,
                team: this.teams.snapshot(c, room),
            })
            return room
        }
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        ensure(room.members.length >= 2, 'Ready check requires a multiplayer roster', ErrorCode.TeamWaitStateSync)
        const deadline = ms(c.now) + this.durations().prepare
        ensure(Number.isSafeInteger(deadline), 'Invalid TeamV2 ready deadline', ErrorCode.GameConfig)
        this.set(room.id, deadline)
        return this.teams.commitRoom(c, { ...room, state: 2, ready: [], pre_start_time: ms(c.now) }, READY_REASON.begin)
    }
    prepare(c, room, request) {
        this.teams.requireTransaction()
        ensure(
            request.cancel === undefined || typeof request.cancel === 'boolean',
            'Invalid TeamV2 prepare flag',
            ErrorCode.ReqParamsError,
        )
        ensure([2, 3].includes(room.state), 'No current TeamV2 preparation', ErrorCode.TeamWaitStateSync)
        ensure(
            room.members.some((member) => member.id === c.id),
            'Not a TeamV2 member',
            ErrorCode.NotInMatchTeam,
        )
        if (request.cancel) return this.stop(c, room)
        if (room.ready.includes(c.id)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: READY_REASON.ready,
                team: this.teams.snapshot(c, room),
                player_id: c.id,
            })
            return room
        }
        ensure(room.state === 2, 'TeamV2 start countdown has already begun', ErrorCode.TeamWaitStateSync)
        const ready = [...room.ready, c.id],
            all = ready.length === room.members.length
        if (all) this.set(room.id, ms(c.now) + this.durations().start)
        return this.teams.commitRoom(
            c,
            { ...room, ready, ...(all ? { state: 3, start_time: ms(c.now) } : {}) },
            all ? READY_REASON.countdown : READY_REASON.ready,
            { playerId: c.id },
        )
    }
    stop(c, room, reason = READY_REASON.cancel) {
        this.teams.requireTransaction()
        this.clear(room.id)
        if (![2, 3].includes(room.state)) return room
        const next = { ...room, state: 1, ready: [] }
        delete next.pre_start_time
        delete next.start_time
        const onlineOverride = new Map(room.members.map((member) => [member.id, this.teams.isOnline(member.id)])),
            saved = this.teams.commitRoom(c, next, 0, { onlineOverride })
        this.teams.publish(c, saved, reason, { onlineOverride })
        return saved
    }
    maintenance(now) {
        ensure(uint(now), 'Invalid TeamV2 ready maintenance clock', ErrorCode.GameConfig)
        const due = this.db
            .prepare('SELECT team_id FROM team_v2_ready_deadlines WHERE deadline_ms<=? ORDER BY team_id')
            .all(ms(now))
        if (!due.length) return []
        ensure(
            typeof this.teams.encodeNotice === 'function',
            'TeamV2 ready maintenance encoder is unavailable',
            ErrorCode.GameConfig,
        )
        const packets = []
        for (const row of due) {
            const room = this.teams.getRoom(row.team_id)
            if (!room || ![2, 3].includes(room.state)) {
                this.clear(row.team_id)
                continue
            }
            this.teams.store.transact(
                room.captain,
                0,
                (state) => {
                    const current = this.teams.getRoom(row.team_id)
                    if (!current || ![2, 3].includes(current.state)) return
                    const c = {
                        id: current.captain,
                        state,
                        now,
                        tables: this.teams.tables,
                        pushBefore: (name, value) =>
                            packets.push(this.teams.encodeNotice(name, value, current.captain)),
                        pushTo: (id, name, value) => packets.push(this.teams.encodeNotice(name, value, id)),
                    }
                    this.stop(c, current, READY_REASON.normal)
                },
                { skipUnchanged: true },
            )
        }
        return packets
    }
}
