import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { TEAM_V2_FAMILY_TYPES } from './team-v2-families.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const clone = (v) => structuredClone(v)
const MEMBER_LIMIT = 3
const WORLD_INVITE_REASON = 17
// Team.proto InviteSyncReason.
const INVITE_REASON = Object.freeze({
    LOGIN: 1,
    INVITING: 2,
    INVITED: 3,
    INVITING_CANCEL: 4,
    INVITED_CANCEL: 5,
    INVITING_REJECT: 6,
    INVITED_REJECT: 7,
    INVITING_ACCEPT: 8,
    INVITED_ACCEPT: 9,
})

/**
 * TeamV2 invite / apply / world-recruit state machine for the local sandbox.
 *
 * Client authority (1.0.2.2, Team.proto):
 *   TeamV2WorldInviteReq { team_id }
 *   TeamV2InviteReq { target_player, team_typ, target }
 *   TeamV2CancelInviteReq { target_player }
 *   TeamV2ReplyInviteReq { player_id, target_player, reject, team_id }
 *   TeamV2ApplyEnterTeamReq { team_id, target, invite_id, inviter_id }
 *   TeamV2InviteSync { reason, inviting, invited, invite_join_team }
 *   TeamV2ApplyEnterTeamNotify { team_id, player_id, name }
 *   TeamV2 { world_invite[], world_inviting, invite_list[] }
 *   TeamV2TeamUpdateNotify { reason, team, player_id, world_invite, check_list }
 *
 * Disassembly of the current client:
 *   TeamMatchDataBeh::req_CSProtoTeamV2WorldInvite (0x2321D80) sends 11854 with
 *   the current team id after IsCreateSTeamed (team exists); the team update
 *   notify reason 17 reads rsp.worldInvite and calls req_PushRecruitToWorld.
 *   TeamMatchDataBeh::req_TeamV2ApplyEnterTeam (0x2322370) sends 11870 with
 *   team_id, invite_id = world invite id and target.dungeonSystemId.
 *   KiboArenaStore::ReqInvitePlayer (0x3431D60) sends 11867 with
 *   targetPlayer + teamTyp 401; CancelReqInvitePlayer (0x3430620) sends 11868;
 *   ReqAcceptPlayer (0x3431810) sends 11869 with playerId = other side,
 *   targetPlayer = self, reject, teamId.
 *
 * Permission / expiry / dedupe rules not carried by the proto are LOCAL
 * policy taken from configs/team-v2-policy.json (members may invite, ttl).
 * Nothing here succeeds without a real room and a real counterpart.
 */
export class TeamV2Invites {
    constructor(teams) {
        this.teams = teams
        this.db = teams.db
        this.db.exec(`CREATE TABLE IF NOT EXISTS team_v2_member_invites(recipient_id INTEGER PRIMARY KEY,team_id INTEGER NOT NULL,inviter_id INTEGER NOT NULL,status TEXT NOT NULL,expires_at INTEGER NOT NULL,payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_v2_applications(team_id INTEGER NOT NULL,player_id INTEGER NOT NULL,invite_id INTEGER NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(team_id,player_id));`)
    }
    ttl() {
        const value = this.teams.policy.invitation_ttl_seconds
        ensure(positive(value), 'TeamV2 invitation policy is malformed', ErrorCode.GameConfig)
        return value
    }
    deadline(now) {
        ensure(uint(now), 'Invalid TeamV2 invitation clock', ErrorCode.GameConfig)
        const value = now + this.ttl()
        ensure(uint(value), 'TeamV2 invitation deadline is invalid', ErrorCode.GameConfig)
        return value
    }
    playerName(state) {
        return Buffer.from(state.player.basic_info.name, 'base64').toString('utf8')
    }
    liveWorldInvites(room, now) {
        ensure(uint(now), 'Invalid TeamV2 world invitation clock', ErrorCode.GameConfig)
        return (room.world_invites ?? []).filter((entry) => entry.expire_time > now)
    }
    pruneWorldInvites(room, now) {
        if (!room.world_invites) return false
        const live = this.liveWorldInvites(room, now)
        if (live.length === room.world_invites.length) return false
        room.world_invites = live
        return true
    }
    worldInvite(c, r) {
        this.teams.requireTransaction()
        let room = this.teams.requireRoom(c, r.team_id)
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        this.teams.requireTarget(c, room, c.id, c.state)
        this.pruneWorldInvites(room, c.now)
        let entry = (room.world_invites ?? []).find((value) => value.inviter === c.id)
        let added = false
        if (!entry) {
            const id = this.teams.store.nextSequence('team_v2_world_invite', 0x7fffffff)
            entry = { id, expire_time: this.deadline(c.now), inviter: c.id }
            room.world_invites = [...(room.world_invites ?? []), entry]
            added = true
        }
        const reasons = new Map(room.members.map((member) => [member.id, 0]))
        reasons.set(c.id, WORLD_INVITE_REASON)
        room = added
            ? this.teams.commitRoom(c, room, 0, {
                  recipientReasons: reasons,
                  worldInvite: new Map([[c.id, entry.id]]),
              })
            : room
        if (!added)
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: WORLD_INVITE_REASON,
                team: this.teams.snapshot(c, room),
                player_id: c.id,
                world_invite: String(entry.id),
            })
        return entry
    }
    worldInvites(room, now) {
        return this.liveWorldInvites(room, now)
    }
    parseInvite(row) {
        let value
        try {
            value = JSON.parse(row.payload)
        } catch {
            ensure(false, 'Saved TeamV2 member invitation JSON is malformed', ErrorCode.GameConfig)
        }
        ensure(
            object(value) &&
                value.schema_version === 1 &&
                value.team_id === String(row.team_id) &&
                value.inviter === row.inviter_id &&
                positive(value.inviter) &&
                positive(value.recipient) &&
                positive(value.inviter_lease) &&
                TEAM_V2_FAMILY_TYPES.includes(value.typ) &&
                positive(value.target?.dungeon_system_id) &&
                uint(value.expires_at) &&
                value.expires_at === row.expires_at &&
                typeof value.inviter_name === 'string' &&
                typeof value.recipient_name === 'string' &&
                ['pending', 'accepted', 'rejected', 'cancelled', 'expired'].includes(row.status),
            'Saved TeamV2 member invitation authority is malformed',
            ErrorCode.GameConfig,
        )
        return value
    }
    wire(offer) {
        return {
            player_id: offer.inviter,
            player_name: offer.inviter_name,
            target_player: offer.recipient,
            target_player_name: offer.recipient_name,
            expired_time: String(offer.expires_at),
            team_id: offer.team_id,
            team_typ: offer.typ,
            target: clone(offer.target),
        }
    }
    invite(c, r) {
        this.teams.requireTransaction()
        const current = this.teams.roomFor(c.id)
        ensure(current, 'Not in a TeamV2 team', ErrorCode.NotInMatchTeam)
        const room = this.teams.requireRoom(c, current.id)
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        this.teams.requireTarget(c, room, c.id, c.state)
        ensure(
            (r.team_typ === undefined || r.team_typ === room.typ) &&
                (r.target === undefined ||
                    r.target?.dungeon_system_id === undefined ||
                    r.target.dungeon_system_id === room.target.dungeon_system_id),
            'TeamV2 invitation fields differ from the team',
            ErrorCode.TeamTargetChanged,
        )
        const id = r.target_player
        ensure(positive(id) && id !== c.id, 'Invalid TeamV2 invitee', ErrorCode.InvalidTarget)
        ensure(this.teams.store.hasPlayer(id), 'TeamV2 invitee does not exist', ErrorCode.InvalidTarget)
        ensure(
            !this.teams.roomFor(id) && !this.teams.legacyMember(id),
            'Invited player is already in a team',
            ErrorCode.TargetAlreadyInTeam,
        )
        ensure(this.teams.isOnline(id), 'Invited player is offline', ErrorCode.PlayerNotOnline)
        const peer = this.teams.readState(c, id)
        this.teams.requireLobby(c, peer)
        this.teams.requireTarget(c, room, id, peer)
        ensure(
            peer.player.basic_info.lv >= room.limit.level,
            'Invitee does not meet the room level limit',
            ErrorCode.TeamMemberLevelNotMet,
        )
        ensure(!this.teams.blocked(c.state, id), 'Inviter has blocked the target', ErrorCode.YouBanTarget)
        ensure(!this.teams.blocked(peer, c.id), 'Target has blocked the inviter', ErrorCode.TargetBanYou)
        ensure(room.members.length < MEMBER_LIMIT, 'TeamV2 is full', ErrorCode.TeamFull)
        const old = this.db.prepare('SELECT * FROM team_v2_member_invites WHERE recipient_id=?').get(id)
        if (old && old.status === 'pending' && old.expires_at > c.now) {
            const offer = this.parseInvite(old)
            ensure(
                old.team_id === Number(room.id) && old.inviter_id === c.id,
                'Another TeamV2 invitation is pending',
                ErrorCode.TargetBeingInvited,
            )
            this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITING,
                inviting: this.wire(offer),
            })
            this.teams.notify(c, id, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED,
                invited: this.wire(offer),
            })
            return offer
        }
        if (old) this.parseInvite(old)
        const expires = this.deadline(c.now)
        const offer = {
            schema_version: 1,
            team_id: room.id,
            inviter: c.id,
            inviter_lease: room.members.find((member) => member.id === c.id).lease,
            recipient: id,
            typ: room.typ,
            target: clone(room.target),
            expires_at: expires,
            inviter_name: this.playerName(c.state),
            recipient_name: this.playerName(peer),
        }
        this.db
            .prepare(
                'INSERT INTO team_v2_member_invites(recipient_id,team_id,inviter_id,status,expires_at,payload)VALUES(?,?,?,?,?,?)ON CONFLICT(recipient_id)DO UPDATE SET team_id=excluded.team_id,inviter_id=excluded.inviter_id,status=excluded.status,expires_at=excluded.expires_at,payload=excluded.payload',
            )
            .run(id, Number(room.id), c.id, 'pending', expires, JSON.stringify(offer))
        room.invite_history = (room.invite_history ?? []).filter((value) => value.player_id !== id)
        room.invite_history.push({ player_id: id, invite_time: c.now })
        this.teams.commitRoom(c, room, 0)
        this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITING,
            inviting: this.wire(offer),
        })
        this.teams.notify(c, id, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITED,
            invited: this.wire(offer),
        })
        return offer
    }
    cancelInvite(c, r) {
        this.teams.requireTransaction()
        ensure(positive(r.target_player), 'Invalid TeamV2 invitation target', ErrorCode.ReqParamsError)
        const row = this.db.prepare('SELECT * FROM team_v2_member_invites WHERE recipient_id=?').get(r.target_player)
        ensure(row, 'No matching TeamV2 invitation', ErrorCode.NotInviteMatchTeam)
        const offer = this.parseInvite(row)
        const room = this.teams.getRoom(row.team_id)
        ensure(
            c.id === offer.inviter || room?.captain === c.id,
            'Only the inviter or team captain may cancel',
            ErrorCode.IsNotMatchTeamLeader,
        )
        if (row.status === 'cancelled') {
            this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITING_CANCEL,
                inviting: this.wire(offer),
            })
            return offer
        }
        ensure(row.status === 'pending', 'TeamV2 invitation is no longer pending', ErrorCode.NotInviteMatchTeam)
        this.db
            .prepare("UPDATE team_v2_member_invites SET status='cancelled' WHERE recipient_id=?")
            .run(row.recipient_id)
        this.teams.notify(c, offer.inviter, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITING_CANCEL,
            inviting: this.wire(offer),
        })
        this.teams.notify(c, offer.recipient, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITED_CANCEL,
            invited: this.wire(offer),
        })
        return offer
    }
    replyInvite(c, r) {
        this.teams.requireTransaction()
        ensure(
            r.target_player === undefined || r.target_player === c.id,
            'TeamV2 reply target differs from the actor',
            ErrorCode.ReqParamsError,
        )
        ensure(r.team_id === undefined || positive(Number(r.team_id)), 'Invalid TeamV2 reply team', ErrorCode.ReqParamsError)
        if (r.team_id !== undefined) {
            const team = this.teams.getRoom(r.team_id)
            if (team?.captain === c.id && positive(r.player_id)) {
                const application = this.db
                    .prepare('SELECT * FROM team_v2_applications WHERE team_id=? AND player_id=?')
                    .get(Number(r.team_id), r.player_id)
                if (application) return this.replyApplication(c, r, team, application)
            }
        }
        return this.replyMemberInvite(c, r)
    }
    replyMemberInvite(c, r) {
        const row = this.db.prepare('SELECT * FROM team_v2_member_invites WHERE recipient_id=?').get(c.id)
        ensure(row, 'No matching TeamV2 invitation', ErrorCode.NotInviteMatchTeam)
        const offer = this.parseInvite(row)
        ensure(
            r.player_id === undefined || r.player_id === offer.inviter,
            'TeamV2 invitation inviter differs from the request',
            ErrorCode.NotInviteMatchTeam,
        )
        ensure(
            r.team_id === undefined || Number(r.team_id) === Number(offer.team_id),
            'TeamV2 invitation team differs from the request',
            ErrorCode.NotInviteMatchTeam,
        )
        const room = this.teams.getRoom(offer.team_id)
        ensure(room, 'Invited TeamV2 no longer exists', ErrorCode.TeamNotExists)
        if (row.status === 'accepted' && room.members.some((member) => member.id === c.id)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: this.teams.reasonForJoin(room),
                team: this.teams.snapshot(c, room),
            })
            return room
        }
        if (row.status === 'rejected' && r.reject) return room
        ensure(row.status === 'pending', 'TeamV2 invitation is no longer pending', ErrorCode.NotInviteMatchTeam)
        ensure(c.now < row.expires_at, 'TeamV2 invitation has expired', ErrorCode.InviteMatchTeamExpired)
        ensure(
            offer.recipient === c.id &&
                room.members.some(
                    (member) => member.id === offer.inviter && member.lease === offer.inviter_lease,
                ),
            'TeamV2 invitation authority changed',
            ErrorCode.TeamTargetChanged,
        )
        if (r.reject) {
            this.db.prepare("UPDATE team_v2_member_invites SET status='rejected' WHERE recipient_id=?").run(c.id)
            this.teams.notify(c, offer.inviter, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITING_REJECT,
                inviting: this.wire(offer),
            })
            this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED_REJECT,
                invited: this.wire(offer),
            })
            return room
        }
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        ensure(
            !this.teams.roomFor(c.id) && !this.teams.legacyMember(c.id),
            'Invitee already joined another team',
            ErrorCode.HaveInvitedAccepted,
        )
        ensure(this.teams.isOnline(offer.inviter), 'Inviter is offline', ErrorCode.PlayerNotOnline)
        const inviter = this.teams.readState(c, offer.inviter)
        this.teams.requireLobby(c, inviter)
        this.teams.requireTarget(c, room, c.id, c.state)
        this.teams.requireTarget(c, room, offer.inviter, inviter)
        ensure(
            c.state.player.basic_info.lv >= room.limit.level,
            'Invitee does not meet the room level limit',
            ErrorCode.TeamMemberLevelNotMet,
        )
        ensure(!this.teams.blocked(c.state, offer.inviter), 'Invitee has blocked inviter', ErrorCode.YouBanTarget)
        ensure(!this.teams.blocked(inviter, c.id), 'Inviter has blocked invitee', ErrorCode.TargetBanYou)
        ensure(room.members.length < MEMBER_LIMIT, 'TeamV2 became full', ErrorCode.TeamFull)
        const site = [1, 2, 3].find((value) => !room.members.some((member) => member.site === value))
        ensure(site, 'TeamV2 has no free site', ErrorCode.TeamFull)
        room.members.push({ id: c.id, site, joined_at: c.now, lease: room.next_member_lease++ })
        ;(room.member_signatures ??= {})[c.id] = this.teams.memberSignature(c, c.id)
        this.teams.match.rosterChanged(c, room)
        const saved = this.teams.commitMembership(
            c,
            room,
            this.teams.reasonForJoin(room),
            new Map([[c.id, this.teams.reasonForJoin(room)]]),
        )
        this.db.prepare("UPDATE team_v2_member_invites SET status='accepted' WHERE recipient_id=?").run(c.id)
        this.db
            .prepare(
                "UPDATE team_v2_applications SET status='accepted' WHERE team_id=? AND player_id=? AND status='pending'",
            )
            .run(Number(saved.id), c.id)
        this.teams.notify(c, offer.inviter, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITING_ACCEPT,
            inviting: this.wire(offer),
        })
        this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITED_ACCEPT,
            invited: this.wire(offer),
        })
        return saved
    }
    parseApplication(row) {
        let value
        try {
            value = JSON.parse(row.payload)
        } catch {
            ensure(false, 'Saved TeamV2 application JSON is malformed', ErrorCode.GameConfig)
        }
        ensure(
            object(value) &&
                value.schema_version === 1 &&
                value.team_id === String(row.team_id) &&
                value.player === row.player_id &&
                value.invite_id === row.invite_id &&
                positive(value.player) &&
                positive(value.invite_id) &&
                typeof value.name === 'string' &&
                uint(value.expires_at) &&
                value.expires_at === row.expires_at &&
                ['pending', 'accepted', 'rejected', 'cancelled', 'expired'].includes(row.status),
            'Saved TeamV2 application authority is malformed',
            ErrorCode.GameConfig,
        )
        return value
    }
    applyView(c, room, application) {
        return {
            player_id: application.player,
            player_name: application.name,
            target_player: room.captain,
            target_player_name: this.playerName(this.teams.readState(c, room.captain)),
            expired_time: String(application.expires_at),
            team_id: room.id,
            team_typ: room.typ,
            target: clone(room.target),
        }
    }
    applyEnterTeam(c, r) {
        this.teams.requireTransaction()
        const room = this.teams.getRoom(r.team_id)
        ensure(room, 'TeamV2 room does not exist', ErrorCode.TeamNotExists)
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        ensure(
            !this.teams.roomFor(c.id) && !this.teams.legacyMember(c.id),
            'Already in a team',
            ErrorCode.IsInMatchTeam,
        )
        ensure(
            r.target === undefined ||
                r.target?.dungeon_system_id === undefined ||
                r.target.dungeon_system_id === room.target.dungeon_system_id,
            'TeamV2 application target differs from the team',
            ErrorCode.TeamTargetChanged,
        )
        ensure(positive(Number(r.invite_id)), 'TeamV2 application invite is missing', ErrorCode.ReqParamsError)
        ensure(
            this.liveWorldInvites(room, c.now).some((entry) => entry.id === Number(r.invite_id)),
            'TeamV2 world invitation is not available',
            ErrorCode.InviteMatchTeamExpired,
        )
        ensure(
            r.inviter_id === undefined || r.inviter_id === 0 || this.teams.store.hasPlayer(r.inviter_id),
            'TeamV2 application inviter does not exist',
            ErrorCode.InvalidTarget,
        )
        this.teams.requireTarget(c, room, c.id, c.state)
        ensure(
            c.state.player.basic_info.lv >= room.limit.level,
            'Applicant does not meet the room level limit',
            ErrorCode.TeamMemberLevelNotMet,
        )
        ensure(room.members.length < MEMBER_LIMIT, 'TeamV2 is full', ErrorCode.TeamFull)
        const old = this.db
            .prepare('SELECT * FROM team_v2_applications WHERE team_id=? AND player_id=?')
            .get(Number(room.id), c.id)
        if (old && old.status === 'pending' && old.expires_at > c.now) {
            const application = this.parseApplication(old)
            this.teams.notify(c, room.captain, 'CSProtoTeamV2ApplyEnterTeamNotify', {
                team_id: room.id,
                player_id: c.id,
                name: application.name,
            })
            return application
        }
        if (old) this.parseApplication(old)
        const expires = this.deadline(c.now)
        const application = {
            schema_version: 1,
            team_id: room.id,
            player: c.id,
            name: this.playerName(c.state),
            invite_id: Number(r.invite_id),
            expires_at: expires,
        }
        this.db
            .prepare(
                'INSERT INTO team_v2_applications(team_id,player_id,invite_id,status,created_at,expires_at,payload)VALUES(?,?,?,?,?,?,?)ON CONFLICT(team_id,player_id)DO UPDATE SET invite_id=excluded.invite_id,status=excluded.status,created_at=excluded.created_at,expires_at=excluded.expires_at,payload=excluded.payload',
            )
            .run(Number(room.id), c.id, application.invite_id, 'pending', c.now, expires, JSON.stringify(application))
        this.teams.notify(c, room.captain, 'CSProtoTeamV2ApplyEnterTeamNotify', {
            team_id: room.id,
            player_id: c.id,
            name: application.name,
        })
        return application
    }
    replyApplication(c, r, room, row) {
        const application = this.parseApplication(row)
        if (row.status === 'accepted' && room.members.some((member) => member.id === application.player)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED_ACCEPT,
                invited: this.applyView(c, room, application),
            })
            return room
        }
        if (row.status === 'rejected' && r.reject) return room
        ensure(row.status === 'pending', 'TeamV2 application is no longer pending', ErrorCode.NotInviteMatchTeam)
        ensure(c.now < row.expires_at, 'TeamV2 application has expired', ErrorCode.InviteMatchTeamExpired)
        if (r.reject) {
            this.db
                .prepare("UPDATE team_v2_applications SET status='rejected' WHERE team_id=? AND player_id=?")
                .run(Number(room.id), application.player)
            this.teams.notify(c, application.player, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED_REJECT,
                invited: this.applyView(c, room, application),
            })
            return room
        }
        this.teams.requireLobby(c)
        this.teams.requireTarget(c, room, application.player, this.teams.readState(c, application.player))
        ensure(this.teams.isOnline(application.player), 'Applicant is offline', ErrorCode.PlayerNotOnline)
        const applicant = this.teams.readState(c, application.player)
        this.teams.requireLobby(c, applicant)
        ensure(
            applicant.player.basic_info.lv >= room.limit.level,
            'Applicant does not meet the room level limit',
            ErrorCode.TeamMemberLevelNotMet,
        )
        ensure(room.members.length < MEMBER_LIMIT, 'TeamV2 became full', ErrorCode.TeamFull)
        const site = [1, 2, 3].find((value) => !room.members.some((member) => member.site === value))
        ensure(site, 'TeamV2 has no free site', ErrorCode.TeamFull)
        room.members.push({ id: application.player, site, joined_at: c.now, lease: room.next_member_lease++ })
        ;(room.member_signatures ??= {})[application.player] = this.teams.memberSignature(c, application.player)
        this.teams.match.rosterChanged(c, room)
        const saved = this.teams.commitMembership(
            c,
            room,
            this.teams.reasonForJoin(room),
            new Map([[application.player, this.teams.reasonForJoin(room)]]),
        )
        this.db
            .prepare("UPDATE team_v2_applications SET status='accepted' WHERE team_id=? AND player_id=?")
            .run(Number(saved.id), application.player)
        this.teams.notify(c, c.id, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITED_ACCEPT,
            invited: this.applyView(c, saved, application),
        })
        this.teams.notify(c, application.player, 'CSProtoTeamV2InviteSync', {
            reason: INVITE_REASON.INVITING_ACCEPT,
            inviting: this.applyView(c, saved, application),
        })
        return saved
    }
    teamGone(c, teamId) {
        const invites = this.db
            .prepare("SELECT * FROM team_v2_member_invites WHERE team_id=? AND status='pending'")
            .all(Number(teamId))
        for (const row of invites) {
            const offer = this.parseInvite(row)
            this.db
                .prepare("UPDATE team_v2_member_invites SET status='cancelled' WHERE recipient_id=?")
                .run(row.recipient_id)
            this.teams.notify(c, offer.recipient, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED_CANCEL,
                invited: this.wire(offer),
            })
        }
        const applications = this.db
            .prepare("SELECT * FROM team_v2_applications WHERE team_id=? AND status='pending'")
            .all(Number(teamId))
        for (const row of applications) {
            const application = this.parseApplication(row)
            this.db
                .prepare("UPDATE team_v2_applications SET status='cancelled' WHERE team_id=? AND player_id=?")
                .run(row.team_id, row.player_id)
            this.teams.notify(c, application.player, 'CSProtoTeamV2InviteSync', {
                reason: INVITE_REASON.INVITED_CANCEL,
                invited: {
                    player_id: application.player,
                    player_name: application.name,
                    target_player: 0,
                    team_id: String(row.team_id),
                    expired_time: String(application.expires_at),
                },
            })
        }
    }
    snapshots(c) {
        const packets = []
        const direct = this.db
            .prepare("SELECT * FROM team_v2_member_invites WHERE (recipient_id=? OR inviter_id=?) AND status='pending' AND expires_at>?")
            .all(c.id, c.id, c.now)
        for (const row of direct) {
            const offer = this.parseInvite(row)
            if (offer.recipient === c.id)
                packets.push({
                    name: 'CSProtoTeamV2InviteSync',
                    value: { reason: INVITE_REASON.LOGIN, invited: this.wire(offer) },
                })
            if (offer.inviter === c.id)
                packets.push({
                    name: 'CSProtoTeamV2InviteSync',
                    value: { reason: INVITE_REASON.LOGIN, inviting: this.wire(offer) },
                })
        }
        const room = this.teams.roomFor(c.id)
        if (room?.captain === c.id)
            for (const row of this.db
                .prepare("SELECT * FROM team_v2_applications WHERE team_id=? AND status='pending' AND expires_at>?")
                .all(Number(room.id), c.now)) {
                const application = this.parseApplication(row)
                packets.push({
                    name: 'CSProtoTeamV2ApplyEnterTeamNotify',
                    value: { team_id: room.id, player_id: application.player, name: application.name },
                })
            }
        return packets
    }
    maintenance(now) {
        ensure(uint(now), 'Invalid TeamV2 invitation maintenance clock', ErrorCode.GameConfig)
        ensure(
            typeof this.teams.encodeNotice === 'function',
            'TeamV2 invitation maintenance encoder is unavailable',
            ErrorCode.GameConfig,
        )
        return this.db
            .transaction(() => {
                const packets = []
                const c = {
                    id: 0,
                    now,
                    tables: this.teams.tables,
                    pushTo: (recipient, name, value) =>
                        packets.push(this.teams.encodeNotice(name, value, recipient)),
                }
                for (const row of this.db
                    .prepare("SELECT * FROM team_v2_member_invites WHERE status='pending' AND expires_at<=?")
                    .all(now)) {
                    const offer = this.parseInvite(row)
                    this.db
                        .prepare("UPDATE team_v2_member_invites SET status='expired' WHERE recipient_id=?")
                        .run(row.recipient_id)
                    this.teams.notify(c, offer.inviter, 'CSProtoTeamV2InviteSync', {
                        reason: INVITE_REASON.INVITING_CANCEL,
                        inviting: this.wire(offer),
                    })
                    this.teams.notify(c, offer.recipient, 'CSProtoTeamV2InviteSync', {
                        reason: INVITE_REASON.INVITED_CANCEL,
                        invited: this.wire(offer),
                    })
                }
                for (const row of this.db
                    .prepare("SELECT * FROM team_v2_applications WHERE status='pending' AND expires_at<=?")
                    .all(now)) {
                    const application = this.parseApplication(row)
                    this.db
                        .prepare("UPDATE team_v2_applications SET status='expired' WHERE team_id=? AND player_id=?")
                        .run(row.team_id, row.player_id)
                    this.teams.notify(c, application.player, 'CSProtoTeamV2InviteSync', {
                        reason: INVITE_REASON.INVITED_REJECT,
                        invited: {
                            player_id: application.player,
                            player_name: application.name,
                            target_player: 0,
                            team_id: String(row.team_id),
                            expired_time: String(application.expires_at),
                        },
                    })
                }
                return packets
            })
            .immediate()
    }
}
