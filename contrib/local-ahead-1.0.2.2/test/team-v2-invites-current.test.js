import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { Store } from '../src/store.js'
import { Game } from '../src/game.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const ids = {
    team: protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').id,
    invite: protocol.byName.get('CSProtoTeamV2InviteSync').id,
    apply: protocol.byName.get('CSProtoTeamV2ApplyEnterTeamNotify').id,
}
class Consumer {
    constructor(id) {
        this.id = id
        this.team = null
        this.updates = []
        this.invites = []
        this.applies = []
    }
    consume(packet) {
        const e = protocol.byId.get(packet.id),
            r = protocol.decode(e.rsp, packet.payload)
        if (packet.id === ids.team) {
            this.updates.push(structuredClone(r))
            if ([0, 1, 2, 7].includes(r.reason) || !this.team) this.team = structuredClone(r.team)
            else this.team.state = r.team.state
        }
        if (packet.id === ids.invite) this.invites.push(structuredClone(r))
        if (packet.id === ids.apply) this.applies.push(structuredClone(r))
    }
}
function fixture({ count = 3, file = ':memory:' } = {}) {
    let now = 1800000000,
        store = new Store(file, { flushIntervalMs: 60000 }),
        game,
        sessions = Array.from({ length: count }, () => ({})),
        seq = 1
    const names = Array.from({ length: count }, (_, i) => `v2-invite-${++fixture.counter}-${i}`),
        models = new Map()
    game = new Game(protocol, store, tables, { clock: () => now, rng: () => 0 })
    game.teamV2.isOnline = (id) => sessions.some((s) => s.id === id && s.entered)
    game.teamV2.connectionKey = (id) => sessions.find((s) => s.id === id && s.entered)?.token ?? null
    const state = (who) => store.load(sessions[who].id).state
    const route = (who, packets) => {
        for (const p of packets) {
            if (!Object.values(ids).includes(p.id)) continue
            const recipient = p.recipient ?? sessions[who].id
            if (!models.has(recipient)) models.set(recipient, new Consumer(recipient))
            models.get(recipient).consume(p)
        }
    }
    const call = (who, name, r = {}) => {
        const e = protocol.byName.get('CSProto' + name)
        assert(e)
        const out = game.dispatch(sessions[who], {
            id: e.id,
            seq: seq++,
            payload: e.req ? protocol.encode(e.req, r) : Buffer.alloc(0),
        })
        route(who, out)
        return out
    }
    for (let who = 0; who < count; who++) {
        call(who, 'EnterGame', { open_id: names[who] })
        models.set(sessions[who].id, new Consumer(sessions[who].id))
        call(who, 'PlayerCustomData', {
            name: Buffer.from('冒险者' + (who + 1)).toString('base64'),
            wardrobe_info: { ...state(who).player.basic_info.wardrobe, sex: 2 },
        })
        store.transact(sessions[who].id, 0, (s) => {
            s.tasks = []
            s.taskRecords = [106001, 106002, 106009, 106010, 106012, 106013].map((task_id) => ({
                task_id,
                count: 1,
                time: now - 1,
            }))
            s.characterCustomized = true
            s.player.basic_info.lv = 40
            Object.assign(s.world, tables.position(tables.find('world_borthpos', 10045)))
            s.entrust ??= { records: {}, starRewards: [], nextInstanceId: 1 }
            s.entrust.records = {
                ...s.entrust.records,
                3: { entrust_star: 1 },
                5: { entrust_star: 1 },
                8: { entrust_star: 1 },
            }
        })
        call(who, 'WorldTimeSync', { world_time: 123 })
    }
    const id = (who) => sessions[who].id,
        model = (who) => models.get(id(who)),
        room = (who) => game.teamV2.roomFor(id(who)),
        create = (who = 0) =>
            call(who, 'TeamV2CreateTeam', {
                player_id: id(who),
                typ: 101,
                target: { dungeon_system_id: 10101 },
                limit: { level: 0 },
            })
    return {
        call,
        id,
        model,
        room,
        create,
        sessions,
        get game() {
            return game
        },
        get store() {
            return store
        },
        advance: (n) => {
            now += n
        },
        now: () => now,
        close() {
            store.close()
        },
    }
}
fixture.counter = 0

test('world invite publishes a real recruit entry and only the requester gets reason 17', () => {
    const f = fixture({ count: 3 })
    try {
        f.create(0)
        f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room(0).id, player_id: f.id(1) })
        f.call(1, 'TeamV2ReplyInviteJoin', { team_id: f.room(0).id, player_id: f.id(1), is_accept: true })
        f.call(0, 'TeamV2WorldInvite', { team_id: f.room(0).id })
        const saved = f.room(0)
        assert.equal(saved.world_invites.length, 1)
        assert.equal(saved.world_invites[0].inviter, f.id(0))
        const mine = f.model(0).updates.at(-1)
        assert.equal(mine.reason, 17)
        assert.equal(mine.world_invite, String(saved.world_invites[0].id))
        assert.equal(mine.team.world_inviting, true)
        assert.equal(mine.team.world_invite[0].id, String(saved.world_invites[0].id))
        const mate = f.model(1).updates.at(-1)
        assert.equal(mate.reason, 0)
        assert.equal(mate.world_invite, undefined)
        assert.equal(mate.team.world_inviting, true)
    } finally {
        f.close()
    }
})

test('direct invite reaches both sides, duplicates are idempotent and cross-team invites are refused', () => {
    const f = fixture({ count: 3 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1), team_typ: 101, target: { dungeon_system_id: 10101 } })
        const invited = f.model(1).invites.at(-1)
        assert.equal(invited.reason, 3)
        assert.equal(invited.invited.player_id, f.id(0))
        assert.equal(invited.invited.target_player, f.id(1))
        assert.equal(invited.invited.team_id, f.room(0).id)
        assert.equal(invited.invited.team_typ, 101)
        assert.equal(invited.invited.target.dungeon_system_id, 10101)
        assert.equal(f.model(0).invites.at(-1).reason, 2)
        const before = f.store.db.prepare('SELECT count(*) n FROM team_v2_member_invites').get().n
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_member_invites').get().n, before)
        f.create(2)
        assert.throws(
            () => f.call(2, 'TeamV2Invite', { target_player: f.id(1) }),
            (e) => e.code === ErrorCode.TargetBeingInvited,
        )
        assert.throws(
            () => f.call(0, 'TeamV2Invite', { target_player: f.id(2) }),
            (e) => e.code === ErrorCode.TargetAlreadyInTeam,
        )
    } finally {
        f.close()
    }
})

test('reply accept joins the team and emits inviting/invited accept reasons', () => {
    const f = fixture({ count: 2 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        f.call(1, 'TeamV2ReplyInvite', {
            player_id: f.id(0),
            target_player: f.id(1),
            team_id: f.room(0).id,
            reject: false,
        })
        assert.deepEqual(f.room(0).members.map((m) => m.id).sort(), [f.id(0), f.id(1)].sort())
        assert.equal(f.model(0).invites.at(-1).reason, 8)
        assert.equal(f.model(1).invites.at(-1).reason, 9)
        assert.equal(f.model(1).team.team_id, f.room(0).id)
    } finally {
        f.close()
    }
})

test('reply reject does not join and is reported to both sides', () => {
    const f = fixture({ count: 3 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        f.call(1, 'TeamV2ReplyInvite', {
            player_id: f.id(0),
            target_player: f.id(1),
            team_id: f.room(0).id,
            reject: true,
        })
        assert.equal(f.room(0).members.length, 1)
        assert.equal(f.model(0).invites.at(-1).reason, 6)
        assert.equal(f.model(1).invites.at(-1).reason, 7)
        assert.throws(
            () => f.call(1, 'TeamV2ReplyInvite', { player_id: f.id(0), team_id: f.room(0).id }),
            (e) => e.code === ErrorCode.NotInviteMatchTeam,
        )
    } finally {
        f.close()
    }
})

test('cancel is limited to the inviter or captain and clears both sides', () => {
    const f = fixture({ count: 3 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        assert.throws(
            () => f.call(1, 'TeamV2CancelInvite', { target_player: f.id(1) }),
            (e) => e.code === ErrorCode.IsNotMatchTeamLeader,
        )
        f.call(0, 'TeamV2CancelInvite', { target_player: f.id(1) })
        assert.equal(f.model(0).invites.at(-1).reason, 4)
        assert.equal(f.model(1).invites.at(-1).reason, 5)
        assert.throws(
            () => f.call(1, 'TeamV2ReplyInvite', { player_id: f.id(0), team_id: f.room(0).id }),
            (e) => e.code === ErrorCode.NotInviteMatchTeam,
        )
    } finally {
        f.close()
    }
})

test('expired invitations are refused and cleared by maintenance', () => {
    const f = fixture({ count: 2 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        f.advance(31)
        assert.throws(
            () => f.call(1, 'TeamV2ReplyInvite', { player_id: f.id(0), team_id: f.room(0).id }),
            (e) => e.code === ErrorCode.InviteMatchTeamExpired,
        )
        const packets = f.game.teamV2.invites.maintenance(f.now())
        assert.ok(packets.length >= 2)
        assert.equal(
            f.store.db.prepare("SELECT status FROM team_v2_member_invites WHERE recipient_id=?").get(f.id(1)).status,
            'expired',
        )
    } finally {
        f.close()
    }
})

test('apply requires a live world invite; the captain approves or rejects', () => {
    const f = fixture({ count: 3 })
    try {
        f.create(0)
        f.call(0, 'TeamV2WorldInvite', { team_id: f.room(0).id })
        const worldInvite = f.room(0).world_invites[0].id
        assert.throws(
            () =>
                f.call(1, 'TeamV2ApplyEnterTeam', {
                    team_id: f.room(0).id,
                    invite_id: worldInvite + 100,
                    target: { dungeon_system_id: 10101 },
                }),
            (e) => e.code === ErrorCode.InviteMatchTeamExpired,
        )
        f.call(1, 'TeamV2ApplyEnterTeam', {
            team_id: f.room(0).id,
            invite_id: worldInvite,
            target: { dungeon_system_id: 10101 },
        })
        const notice = f.model(0).applies.at(-1)
        assert.equal(notice.team_id, f.room(0).id)
        assert.equal(notice.player_id, f.id(1))
        assert.equal(notice.name, '冒险者2')
        assert.throws(
            () =>
                f.call(
                    2,
                    'TeamV2ReplyInvite',
                    { player_id: f.id(1), target_player: f.id(2), team_id: f.room(0).id },
                ),
            (e) => e.code === ErrorCode.NotInviteMatchTeam,
        )
        f.call(0, 'TeamV2ReplyInvite', {
            player_id: f.id(1),
            target_player: f.id(0),
            team_id: f.room(0).id,
            reject: false,
        })
        assert.deepEqual(f.room(0).members.map((m) => m.id).sort(), [f.id(0), f.id(1)].sort())
        assert.equal(f.model(1).invites.at(-1).reason, 8)
        assert.equal(f.model(0).invites.at(-1).reason, 9)
    } finally {
        f.close()
    }
})

test('captain rejection leaves the applicant outside the team', () => {
    const f = fixture({ count: 2 })
    try {
        f.create(0)
        f.call(0, 'TeamV2WorldInvite', { team_id: f.room(0).id })
        f.call(1, 'TeamV2ApplyEnterTeam', {
            team_id: f.room(0).id,
            invite_id: f.room(0).world_invites[0].id,
            target: { dungeon_system_id: 10101 },
        })
        f.call(0, 'TeamV2ReplyInvite', {
            player_id: f.id(1),
            target_player: f.id(0),
            team_id: f.room(0).id,
            reject: true,
        })
        assert.equal(f.room(0).members.length, 1)
        assert.equal(f.model(1).invites.at(-1).reason, 7)
        assert.equal(
            f.store.db
                .prepare('SELECT status FROM team_v2_applications WHERE team_id=? AND player_id=?')
                .get(Number(f.room(0).id), f.id(1)).status,
            'rejected',
        )
    } finally {
        f.close()
    }
})

test('a full team refuses new applications', () => {
    const f = fixture({ count: 4 })
    try {
        f.create(0)
        for (const who of [1, 2]) {
            f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room(0).id, player_id: f.id(who) })
            f.call(who, 'TeamV2ReplyInviteJoin', {
                team_id: f.room(0).id,
                player_id: f.id(who),
                is_accept: true,
            })
        }
        f.call(0, 'TeamV2WorldInvite', { team_id: f.room(0).id })
        assert.throws(
            () =>
                f.call(3, 'TeamV2ApplyEnterTeam', {
                    team_id: f.room(0).id,
                    invite_id: f.room(0).world_invites[0].id,
                    target: { dungeon_system_id: 10101 },
                }),
            (e) => e.code === ErrorCode.TeamFull,
        )
    } finally {
        f.close()
    }
})

test('login snapshots replay pending invitations and applications', () => {
    const f = fixture({ count: 2 })
    try {
        f.create(0)
        f.call(0, 'TeamV2Invite', { target_player: f.id(1) })
        f.call(0, 'TeamV2WorldInvite', { team_id: f.room(0).id })
        const packets = f.game.teamV2.loginSnapshots({
            id: f.id(1),
            state: f.store.load(f.id(1)).state,
            now: f.now(),
            tables,
        })
        const invite = packets.find((p) => p.name === 'CSProtoTeamV2InviteSync')
        assert.equal(invite.value.reason, 1)
        assert.equal(invite.value.invited.target_player, f.id(1))
        const captain = f.game.teamV2.loginSnapshots({
            id: f.id(0),
            state: f.store.load(f.id(0)).state,
            now: f.now(),
            tables,
        })
        assert.ok(captain.some((p) => p.name === 'CSProtoTeamV2InviteSync' && p.value.inviting))
    } finally {
        f.close()
    }
})
