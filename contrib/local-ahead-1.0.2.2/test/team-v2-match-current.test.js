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
    match: protocol.byName.get('CSProtoTeamV2MatchNotify').id,
    invite: protocol.byName.get('CSProtoTeamV2InviteSync').id,
    leave: protocol.byName.get('CSProtoTeamV2MemberLeaveNotify').id,
}
class Consumer {
    constructor(id) {
        this.id = id
        this.team = null
        this.matches = []
    }
    consume(packet) {
        const e = protocol.byId.get(packet.id),
            r = protocol.decode(e.rsp, packet.payload)
        if (packet.id === ids.team) {
            if ([0, 1, 2, 7].includes(r.reason) || !this.team) this.team = structuredClone(r.team)
            else this.team.state = r.team.state
        }
        if (packet.id === ids.match) this.matches.push(structuredClone(r))
        if (packet.id === ids.leave && this.team?.team_id === r.team_id) {
            if (r.player_id === this.id) this.team = null
            else this.team.member_list = this.team.member_list.filter((m) => m.player_id !== r.player_id)
        }
    }
}
function fixture({ count = 3, file = ':memory:' } = {}) {
    let now = 1800000000,
        store = new Store(file, { flushIntervalMs: 60000 }),
        game,
        sessions = Array.from({ length: count }, () => ({})),
        seq = 1
    const names = Array.from({ length: count }, (_, i) => `v2-match-${++fixture.counter}-${i}`),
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
        room = (who) => game.teamV2.roomFor(id(who)),
        matchOf = (who) => models.get(id(who)).matches.at(-1),
        start = (who, target = { typ: 101, dungeon_system_id: 10101 }, name = 'TeamV2StartMatch') =>
            name === 'TeamV2StartTeamMatch'
                ? call(who, name, { team_id: room(who).id })
                : call(who, name, { typ: target.typ, dungeon_system_id: target.dungeon_system_id, target })
    return {
        call,
        start,
        id,
        room,
        matchOf,
        models,
        route,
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

test('11835 without a room creates the S team and queues; a second local player matches into it', () => {
    const f = fixture({ count: 2 })
    try {
        f.start(0)
        assert.equal(f.room(0).members.length, 1)
        assert.deepEqual(
            { reason: f.matchOf(0).reason, state: f.matchOf(0).match.state },
            { reason: 4, state: 1 },
        )
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 1)
        f.start(1)
        for (const who of [0, 1]) {
            const last = f.matchOf(who)
            assert.equal(last.reason, 5)
            assert.equal(last.succeed, true)
            assert.equal(last.match.state, 2)
            assert.equal(last.match.target.dungeon_system_id, 10101)
        }
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 0)
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_rooms').get().n, 1)
        const merged = f.room(0)
        assert.deepEqual(merged.members.map((m) => m.id).sort(), [f.id(0), f.id(1)].sort())
        assert.deepEqual(
            merged.members.map((m) => m.site).sort(),
            [1, 2],
        )
        assert.equal(f.models.get(f.id(1)).team.team_id, merged.id)
    } finally {
        f.close()
    }
})

test('11836 cancels a queue and clears the client match state', () => {
    const f = fixture({ count: 1 })
    try {
        f.start(0)
        f.call(0, 'TeamV2CancelMatch', { typ: 101, dungeon_system_id: 10101 })
        const last = f.matchOf(0)
        assert.equal(last.reason, 2)
        assert.equal(last.match.state, 0)
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 0)
    } finally {
        f.close()
    }
})

test('a solo queue times out at the client match window and is not faked into success', () => {
    const f = fixture({ count: 1 })
    try {
        f.start(0)
        f.advance(179)
        assert.deepEqual(f.game.teamV2.match.maintenance(f.now()), [])
        f.advance(2)
        const packets = f.game.teamV2.match.maintenance(f.now())
        assert.equal(packets.length, 1)
        f.route(0, packets)
        const last = f.matchOf(0)
        assert.equal(last.reason, 3)
        assert.equal(last.match.state, 0)
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 0)
    } finally {
        f.close()
    }
})

test('different target families never match; cancel is available to the captain', () => {
    const f = fixture({ count: 2 })
    try {
        f.start(0, { typ: 101, dungeon_system_id: 10101 })
        f.start(1, { typ: 1, dungeon_system_id: 10101 })
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 2)
        assert.equal(f.matchOf(0).match.state, 1)
        assert.equal(f.matchOf(1).match.state, 1)
        f.call(1, 'TeamV2CancelMatch', {})
        assert.equal(f.matchOf(1).reason, 2)
    } finally {
        f.close()
    }
})

test('11857 starts matching for an existing team and a two-member team succeeds locally', () => {
    const f = fixture({ count: 2 })
    try {
        f.call(0, 'TeamV2CreateTeam', {
            player_id: f.id(0),
            typ: 101,
            target: { dungeon_system_id: 10101 },
            limit: { level: 0 },
        })
        f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room(0).id, player_id: f.id(1) })
        f.call(1, 'TeamV2ReplyInviteJoin', { team_id: f.room(0).id, player_id: f.id(1), is_accept: true })
        f.start(0, undefined, 'TeamV2StartTeamMatch')
        const last = f.matchOf(0)
        assert.equal(last.reason, 5)
        assert.equal(last.match.state, 2)
    } finally {
        f.close()
    }
})

test('non-captain, target mismatch and prepare-during-match are explicit errors', () => {
    const f = fixture({ count: 2 })
    try {
        f.call(0, 'TeamV2CreateTeam', {
            player_id: f.id(0),
            typ: 101,
            target: { dungeon_system_id: 10101 },
            limit: { level: 0 },
        })
        f.start(0)
        assert.throws(
            () => f.call(0, 'TeamV2StartPrepare', { team_id: f.room(0).id }),
            (e) => e.code === ErrorCode.IsMatching,
        )
        f.call(0, 'TeamV2CancelMatch', {})
        f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room(0).id, player_id: f.id(1) })
        f.call(1, 'TeamV2ReplyInviteJoin', { team_id: f.room(0).id, player_id: f.id(1), is_accept: true })
        assert.throws(
            () => f.start(1),
            (e) => e.code === ErrorCode.IsNotMatchTeamLeader,
        )
        assert.throws(
            () => f.start(0, { typ: 101, dungeon_system_id: 10102 }),
            (e) => e.code === ErrorCode.TeamTargetChanged,
        )
    } finally {
        f.close()
    }
})

test('a roster change while queued cancels the queue instead of matching a stale roster', () => {
    const f = fixture({ count: 2 })
    try {
        f.call(0, 'TeamV2CreateTeam', {
            player_id: f.id(0),
            typ: 101,
            target: { dungeon_system_id: 10101 },
            limit: { level: 0 },
        })
        f.start(0)
        f.call(0, 'TeamV2InviteJoinTeam', { team_id: f.room(0).id, player_id: f.id(1) })
        f.call(1, 'TeamV2ReplyInviteJoin', { team_id: f.room(0).id, player_id: f.id(1), is_accept: true })
        assert.equal(f.store.db.prepare('SELECT count(*) n FROM team_v2_matches').get().n, 0)
        assert.equal(f.matchOf(0).reason, 2)
    } finally {
        f.close()
    }
})

test('reconnect replays a running queue as MATCHING with reason LOGIN', () => {
    const f = fixture({ count: 1 })
    try {
        f.start(0)
        const packets = f.game.teamV2.loginSnapshots({
            id: f.id(0),
            state: f.store.load(f.id(0)).state,
            now: f.now(),
            tables,
        })
        const match = packets.find((p) => p.name === 'CSProtoTeamV2MatchNotify')
        assert(match)
        assert.equal(match.value.reason, 1)
        assert.equal(match.value.match.state, 1)
    } finally {
        f.close()
    }
})
