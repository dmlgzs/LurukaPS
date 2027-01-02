import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { teamV2Target } from './team-v2-eligibility.js'
import { TEAM_V2_FAMILY_TYPES } from './team-v2-families.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const milliseconds = (n) => Number.isSafeInteger(n) && n >= 0
const positiveMilliseconds = (n) => milliseconds(n) && n > 0
const clone = (value) => structuredClone(value)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const MEMBER_LIMIT = 3
// A shared TeamV2 run itself requires at least two participants
// (team-v2-run-ledger.js admit: room.members.length >= 2), so a local match
// below that size could only produce a dead end. The client campaign family
// still scales a dungeon for one player (dungeon_multi_index.simpleNum), but
// this server's shared-run authority does not, so matching never claims it.
const MIN_MATCH_MEMBERS = 2
// Team.proto TeamV2MatchUpdateReason / TeamV2MatchState.
const MATCH_REASON = Object.freeze({ LOGIN: 1, CANCEL: 2, TIMEOUT: 3, START: 4, SUCCESS: 5 })
const MATCH_STATE = Object.freeze({ NONE: 0, MATCHING: 1, SUCCESS: 2 })
// Team.proto TeamV2UpdateReason T2UR_JOIN: the only "new team" reason that
// fits a participant moved into another room (IsNewTeam accepts 1/7/2).
const TEAM_UPDATE_JOIN = 7

/**
 * Local TeamV2 matchmaking for this single-process sandbox server.
 *
 * Client authority (1.0.2.2):
 *   Team.proto TeamV2StartMatchReq { typ, dungeon_system_id, target }
 *   Team.proto TeamV2MatchNotify { typ, dungeon_system_id, match_time, succeed, reason, match }
 *   Team.proto TeamV2Match { state, target, timestamp }
 *   Team.proto TeamV2MatchState { NONE=0, MATCHING=1, SUCCESS=2 }
 *   Team.proto TeamV2MatchUpdateReason { LOGIN=1, CANCEL=2, TIMEOUT=3, START=4, SUCCESS=5 }
 *
 * Disassembly of the current client:
 *   TeamMatchDataBeh::CSProtoTeamV2StartMatch (RVA 0x23196C0) constructs only
 *   TeamV2MatchTarget { typ = CampType, dungeonSystemId = SystemId } and sends
 *   11835; it sends no team id and no top-level typ/dungeon_system_id.
 *   TeamMatchDataBeh::CSProtoTeamV2MatchNotify (0x2318C60) forwards to
 *   SetMatchInfo (0x231ED60), which reads rsp.match.state and
 *   rsp.match.timestamp (reason TIMEOUT additionally shows a client message).
 *   match_time is not read there, so it follows the existing optional-zero
 *   reset precedent instead of inventing a countdown.
 *
 * Matching policy: rooms queue by target. Two rooms are matched when their
 * combined roster is at least MIN_MATCH_MEMBERS and at most MEMBER_LIMIT.
 * The earliest queued room keeps its id; the other room's members move into
 * it with fresh sites/leases. A roster that changes while queued cancels the
 * queue. Nothing succeeds without a real second participant.
 */
export class TeamV2Match {
    constructor(teams) {
        this.teams = teams
        this.db = teams.db
        this.db.exec(`CREATE TABLE IF NOT EXISTS team_v2_matches(
            team_id INTEGER PRIMARY KEY,
            typ INTEGER NOT NULL,
            dungeon_system_id INTEGER NOT NULL,
            status TEXT NOT NULL,
            queued_ms INTEGER NOT NULL,
            expires_ms INTEGER NOT NULL,
            payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS team_v2_match_pool ON team_v2_matches(status,typ,dungeon_system_id,queued_ms);`)
    }
    clockMs(now) {
        ensure(uint(now), 'Invalid TeamV2 match clock', ErrorCode.GameConfig)
        const value = now * 1000
        ensure(Number.isSafeInteger(value), 'Invalid TeamV2 match clock', ErrorCode.GameConfig)
        return value
    }
    windowMs() {
        // MULIT_MATCH_MAX_TIME_DEFAULT is the current client's default match
        // window (180 seconds); no server-only duration is invented.
        const rows = this.teams.tables.get('game').filter((row) => row.title === 'MULIT_MATCH_MAX_TIME_DEFAULT')
        ensure(
            rows.length === 1 && rows[0].type === 'int' && /^[1-9]\d*$/.test(rows[0].value),
            'TeamV2 match window configuration is unavailable',
            ErrorCode.GameConfig,
        )
        const value = Number(rows[0].value) * 1000
        ensure(
            Number.isSafeInteger(value) && value <= 0x7fffffff,
            'Invalid TeamV2 match window',
            ErrorCode.GameConfig,
        )
        return value
    }
    members(room) {
        return [...room.members]
            .sort((a, b) => a.site - b.site)
            .map(({ id, site, lease }) => ({ id, site, lease }))
    }
    contextMatches(room, match) {
        return (
            room.id === match.team_id &&
            room.typ === match.typ &&
            room.target.dungeon_system_id === match.dungeon_system_id &&
            same(this.members(room), match.members)
        )
    }
    get(teamId) {
        const row = this.db.prepare('SELECT * FROM team_v2_matches WHERE team_id=?').get(Number(teamId))
        if (!row) return null
        let match
        try {
            match = JSON.parse(row.payload)
        } catch {
            ensure(false, 'Malformed TeamV2 match JSON', ErrorCode.GameConfig)
        }
        ensure(
            match?.version === 1 &&
                match.team_id === String(row.team_id) &&
                match.status === row.status &&
                match.status === 'matching' &&
                TEAM_V2_FAMILY_TYPES.includes(match.typ) &&
                match.typ === row.typ &&
                positive(match.dungeon_system_id) &&
                match.dungeon_system_id === row.dungeon_system_id &&
                milliseconds(match.queued_ms) &&
                positiveMilliseconds(match.expires_ms) &&
                match.expires_ms > match.queued_ms &&
                match.queued_ms === row.queued_ms &&
                match.expires_ms === row.expires_ms &&
                Array.isArray(match.members) &&
                match.members.length >= 1 &&
                match.members.length <= MEMBER_LIMIT &&
                match.members.every(
                    (member) =>
                        member &&
                        positive(member.id) &&
                        Number.isInteger(member.site) &&
                        member.site >= 1 &&
                        member.site <= MEMBER_LIMIT &&
                        positive(member.lease),
                ) &&
                new Set(match.members.map((member) => member.id)).size === match.members.length &&
                new Set(match.members.map((member) => member.site)).size === match.members.length &&
                new Set(match.members.map((member) => member.lease)).size === match.members.length,
            'Saved TeamV2 match is malformed',
            ErrorCode.GameConfig,
        )
        return match
    }
    save(match) {
        this.teams.requireTransaction()
        this.db
            .prepare(
                'INSERT INTO team_v2_matches(team_id,typ,dungeon_system_id,status,queued_ms,expires_ms,payload)VALUES(?,?,?,?,?,?,?)ON CONFLICT(team_id)DO UPDATE SET typ=excluded.typ,dungeon_system_id=excluded.dungeon_system_id,status=excluded.status,queued_ms=excluded.queued_ms,expires_ms=excluded.expires_ms,payload=excluded.payload',
            )
            .run(
                Number(match.team_id),
                match.typ,
                match.dungeon_system_id,
                match.status,
                match.queued_ms,
                match.expires_ms,
                JSON.stringify(match),
            )
    }
    delete(teamId) {
        this.db.prepare('DELETE FROM team_v2_matches WHERE team_id=?').run(Number(teamId))
    }
    clear(room) {
        this.delete(room.id)
    }
    value(room, { reason, state, succeed = false, timestamp = 0 }) {
        return {
            typ: room.typ,
            dungeon_system_id: room.target.dungeon_system_id,
            match_time: '0',
            succeed,
            reason,
            match: {
                state,
                target: { typ: room.typ, dungeon_system_id: room.target.dungeon_system_id },
                timestamp: String(timestamp),
            },
        }
    }
    notify(c, room, options, recipients) {
        const value = this.value(room, options)
        for (const id of recipients ?? room.members.map((member) => member.id))
            this.teams.notify(c, id, 'CSProtoTeamV2MatchNotify', value)
    }
    requestTarget(request) {
        const target = request?.target && typeof request.target === 'object' ? request.target : {}
        const typ = target.typ ?? request?.typ,
            dungeon = target.dungeon_system_id ?? request?.dungeon_system_id
        ensure(
            (target.typ === undefined || request?.typ === undefined || target.typ === request.typ) &&
                (target.dungeon_system_id === undefined ||
                    request?.dungeon_system_id === undefined ||
                    target.dungeon_system_id === request.dungeon_system_id),
            'TeamV2 match request fields disagree',
            ErrorCode.ReqParamsError,
        )
        return teamV2Target(this.teams.tables, typ, { dungeon_system_id: dungeon })
    }
    requireQueued(room) {
        const match = this.get(room.id)
        ensure(match, 'TeamV2 is not matching', ErrorCode.MatchingTeamNotStart)
        ensure(this.contextMatches(room, match), 'TeamV2 match roster changed', ErrorCode.TeamWaitStateSync)
        return match
    }
    requireMembers(c, room) {
        for (const member of room.members) {
            ensure(this.teams.isOnline(member.id), 'TeamV2 participant is offline', ErrorCode.PlayerNotOnline)
            const state = this.teams.readState(c, member.id)
            this.teams.requireLobby(c, state)
            this.teams.requireTarget(c, room, member.id, state)
        }
    }
    enqueue(c, room) {
        const existing = this.get(room.id)
        if (existing) {
            if (this.contextMatches(room, existing)) {
                this.notify(c, room, { reason: MATCH_REASON.START, state: MATCH_STATE.MATCHING, timestamp: c.now })
                return room
            }
            this.delete(room.id)
            this.notify(c, room, { reason: MATCH_REASON.CANCEL, state: MATCH_STATE.NONE })
        }
        this.requireMembers(c, room)
        const queued = this.clockMs(c.now),
            match = {
                version: 1,
                team_id: room.id,
                typ: room.typ,
                dungeon_system_id: room.target.dungeon_system_id,
                status: 'matching',
                members: this.members(room),
                queued_ms: queued,
                expires_ms: queued + this.windowMs(),
            }
        ensure(
            Number.isSafeInteger(match.expires_ms) && match.expires_ms > match.queued_ms,
            'Invalid TeamV2 match deadline',
            ErrorCode.GameConfig,
        )
        this.save(match)
        this.notify(c, room, { reason: MATCH_REASON.START, state: MATCH_STATE.MATCHING, timestamp: c.now })
        return this.tryMatch(c, room)
    }
    candidateRooms(room) {
        return this.db
            .prepare(
                "SELECT team_id FROM team_v2_matches WHERE status='matching' AND typ=? AND dungeon_system_id=? AND team_id<>? ORDER BY queued_ms,team_id",
            )
            .all(room.typ, room.target.dungeon_system_id, Number(room.id))
    }
    compatible(c, host, guest) {
        if (host.members.length + guest.members.length > MEMBER_LIMIT) return false
        if (![1].includes(host.state) || ![1].includes(guest.state)) return false
        if (host.change_target || guest.change_target) return false
        const rooms = [host, guest]
        for (const room of rooms)
            for (const member of room.members) {
                if (!this.teams.isOnline(member.id)) return false
                let state
                try {
                    state = this.teams.readState(c, member.id)
                } catch {
                    return false
                }
                if (!state || state.player?.basic_info?.lv === undefined) return false
                if (state.player.basic_info.lv < host.limit.level || state.player.basic_info.lv < guest.limit.level)
                    return false
                try {
                    this.teams.requireLobby(c, state)
                    this.teams.requireTarget(c, host, member.id, state)
                } catch {
                    return false
                }
            }
        return true
    }
    merge(c, host, guest) {
        this.teams.requireTransaction()
        ensure(host.id !== guest.id, 'TeamV2 match cannot merge a room with itself', ErrorCode.GameConfig)
        ensure(host.members.length + guest.members.length <= MEMBER_LIMIT, 'TeamV2 match is full', ErrorCode.TeamFull)
        const hostIds = new Set(host.members.map((member) => member.id)),
            guestMembers = [...guest.members].sort((a, b) => a.site - b.site),
            used = new Set(host.members.map((member) => member.site)),
            moved = []
        for (const member of guestMembers) {
            ensure(!hostIds.has(member.id), 'TeamV2 match members overlap', ErrorCode.GameConfig)
            const site = [1, 2, 3].find((value) => !used.has(value))
            ensure(site, 'TeamV2 match has no free site', ErrorCode.TeamFull)
            used.add(site)
            ensure(host.next_member_lease < 0xffffffff, 'TeamV2 member lease exhausted', ErrorCode.GameConfig)
            moved.push({ id: member.id, site, joined_at: c.now, lease: host.next_member_lease++ })
        }
        host.members.push(...moved)
        host.limit = { level: Math.max(host.limit.level, guest.limit.level) }
        host.invite_history = host.invite_history ?? []
        // The guest room stops existing; its members are not leaving the game,
        // they are moved into the surviving room, so no leave receipt is made.
        this.db.prepare('DELETE FROM team_v2_members WHERE team_id=?').run(Number(guest.id))
        this.teams.invites?.teamGone(c, guest.id)
        this.db
            .prepare("UPDATE team_v2_invites SET status='cancelled' WHERE team_id=? AND status='pending'")
            .run(Number(guest.id))
        this.db.prepare('DELETE FROM team_v2_rooms WHERE id=?').run(Number(guest.id))
        this.delete(guest.id)
        this.delete(host.id)
        const reasons = new Map([...hostIds].map((id) => [id, 0]))
        for (const member of moved) reasons.set(member.id, TEAM_UPDATE_JOIN)
        const saved = this.teams.commitMembership(c, host, 0, reasons)
        this.notify(c, saved, { reason: MATCH_REASON.SUCCESS, state: MATCH_STATE.SUCCESS, succeed: true, timestamp: c.now })
        return saved
    }
    succeed(c, room) {
        this.delete(room.id)
        this.notify(c, room, { reason: MATCH_REASON.SUCCESS, state: MATCH_STATE.SUCCESS, succeed: true, timestamp: c.now })
        return room
    }
    tryMatch(c, room) {
        const match = this.get(room.id)
        if (!match) return room
        if (room.members.length >= MIN_MATCH_MEMBERS) return this.succeed(c, room)
        for (const row of this.candidateRooms(room)) {
            const guest = this.teams.getRoom(row.team_id)
            if (!guest) {
                this.delete(row.team_id)
                continue
            }
            const guestMatch = this.get(row.team_id)
            if (!guestMatch || !this.contextMatches(guest, guestMatch)) {
                this.delete(row.team_id)
                continue
            }
            if (!this.compatible(c, room, guest)) continue
            return this.merge(c, room, guest)
        }
        return room
    }
    start(c, request) {
        this.teams.requireTransaction()
        this.teams.requireLobby(c)
        const requested = this.requestTarget(request)
        let room = this.teams.roomFor(c.id)
        if (!room) {
            // The current client sends 11835 with only a target and no team id
            // (0x23196C0). A sandbox player may have only the local C team, so
            // the S-side room is created from the request target.
            room = this.teams.create(c, {
                player_id: c.id,
                typ: requested.typ,
                target: clone(requested.target),
                limit: { level: 0 },
            })
            return this.enqueue(c, room)
        }
        room = this.teams.requireRoom(c, room.id, { captain: true })
        this.teams.requireNormal(room)
        ensure(
            room.typ === requested.typ && same(room.target, requested.target),
            'TeamV2 match target differs from the team',
            ErrorCode.TeamTargetChanged,
        )
        return this.enqueue(c, room)
    }
    startTeam(c, request) {
        this.teams.requireTransaction()
        const room = this.teams.requireRoom(c, request.team_id, { captain: true })
        this.teams.requireLobby(c)
        this.teams.requireNormal(room)
        return this.enqueue(c, room)
    }
    cancel(c, request, byTeam = false) {
        this.teams.requireTransaction()
        let room
        if (byTeam) room = this.teams.requireRoom(c, request.team_id, { captain: true })
        else {
            room = this.teams.roomFor(c.id)
            ensure(room, 'Not in a TeamV2 team', ErrorCode.NotInMatchTeam)
            ensure(room.captain === c.id, 'Only the TeamV2 captain may operate', ErrorCode.IsNotMatchTeamLeader)
        }
        const match = this.get(room.id)
        if (match) {
            ensure(this.contextMatches(room, match), 'TeamV2 match roster changed', ErrorCode.TeamWaitStateSync)
            this.delete(room.id)
        }
        // Cancelling after a success notification is a normal late client
        // action: replying with the NONE state clears the page either way.
        this.notify(c, room, { reason: MATCH_REASON.CANCEL, state: MATCH_STATE.NONE })
        return room
    }
    rosterChanged(c, room) {
        const match = this.get(room.id)
        if (!match) return
        this.delete(room.id)
        if (room.members.length)
            this.notify(c, room, { reason: MATCH_REASON.CANCEL, state: MATCH_STATE.NONE })
    }
    snapshots(c) {
        const room = this.teams.roomFor(c.id)
        if (!room) return []
        const match = this.get(room.id)
        if (!match || !this.contextMatches(room, match)) return []
        return [
            {
                name: 'CSProtoTeamV2MatchNotify',
                value: this.value(room, { reason: MATCH_REASON.LOGIN, state: MATCH_STATE.MATCHING, timestamp: c.now }),
            },
        ]
    }
    maintenance(now) {
        const rows = this.db.prepare("SELECT team_id FROM team_v2_matches WHERE status='matching'").all()
        if (!rows.length) return []
        const ms = this.clockMs(now)
        ensure(
            typeof this.teams.encodeNotice === 'function',
            'TeamV2 maintenance encoder is unavailable',
            ErrorCode.GameConfig,
        )
        return this.db
            .transaction(() => {
                const packets = [],
                    c = {
                        id: 0,
                        now,
                        tables: this.teams.tables,
                        pushTo: (recipient, name, value) =>
                            packets.push(this.teams.encodeNotice(name, value, recipient)),
                    }
                for (const row of rows) {
                    const match = this.get(row.team_id),
                        room = this.teams.getRoom(row.team_id)
                    if (!match || !room) {
                        this.delete(row.team_id)
                        continue
                    }
                    if (!this.contextMatches(room, match)) {
                        this.notify(c, room, { reason: MATCH_REASON.CANCEL, state: MATCH_STATE.NONE })
                        this.delete(row.team_id)
                        continue
                    }
                    if (match.expires_ms > ms) continue
                    this.notify(c, room, { reason: MATCH_REASON.TIMEOUT, state: MATCH_STATE.NONE })
                    this.delete(row.team_id)
                }
                return packets
            })
            .immediate()
    }
}
