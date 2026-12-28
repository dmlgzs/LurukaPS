import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { compileSharedTeamTarget } from './team-v2-run-target.js'
import { deadlineQuery } from './deadline-query.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    ms = (now) => {
        ensure(uint(now), 'Malformed TeamV2 preparation clock', ErrorCode.GameConfig)
        return now * 1000
    },
    hash = (value) => createHash('sha256').update(value).digest('hex'),
    same = (a, b) => JSON.stringify(a) === JSON.stringify(b),
    active = (p) => ['preparing', 'countdown'].includes(p?.status),
    reasons = { begin: 3, ready: 4, normal: 5, countdown: 6, cancel: 16 }

// Preparation authority only. A real entry adapter must be supplied before
// this can accept a start;the lobby's public backend remains a separate gate.
export class TeamV2Preparation {
    constructor(teams, { enter } = {}) {
        this.teams = teams
        this.db = teams.db
        this.enter = enter
        this.db.exec(`CREATE TABLE IF NOT EXISTS team_v2_preparations (
            team_id INTEGER PRIMARY KEY,status TEXT NOT NULL,deadline_ms INTEGER NOT NULL,payload TEXT NOT NULL
        );CREATE INDEX IF NOT EXISTS team_v2_preparation_deadline ON team_v2_preparations(status,deadline_ms);`)
        this.deadlines = deadlineQuery(
            this.db,
            "SELECT team_id FROM team_v2_preparations WHERE status IN ('preparing','countdown') AND deadline_ms<=?",
            "SELECT MIN(deadline_ms) FROM team_v2_preparations WHERE status IN ('preparing','countdown')",
        )
    }
    durations() {
        const get = (title) => {
            const rows = this.teams.tables.get('game').filter((row) => row.title === title)
            ensure(
                rows.length === 1 && rows[0].type === 'int' && /^[1-9]\d*$/.test(rows[0].value),
                'Current TeamV2 preparation duration is unavailable',
                ErrorCode.GameConfig,
            )
            const value = Number(rows[0].value) * 1000
            ensure(
                Number.isSafeInteger(value) && value <= 0x7fffffff,
                'Invalid TeamV2 preparation duration',
                ErrorCode.GameConfig,
            )
            return value
        }
        return { prepare: get('MULIT_PREPARE_TIME'), start: get('MULIT_START_TIME') }
    }
    get(id) {
        const row = this.db.prepare('SELECT * FROM team_v2_preparations WHERE team_id=?').get(Number(id))
        if (!row) return null
        let p
        try {
            p = JSON.parse(row.payload)
        } catch {
            ensure(false, 'Malformed TeamV2 preparation JSON', ErrorCode.GameConfig)
        }
        ensure(
            p?.version === 1 &&
                p.team_id === String(row.team_id) &&
                p.status === row.status &&
                ['preparing', 'countdown', 'handed_off', 'cancelled', 'expired', 'changed', 'check_failed'].includes(
                    p.status,
                ) &&
                uint(p.epoch) &&
                p.epoch > 0 &&
                uint(p.captain) &&
                p.captain > 0 &&
                typeof p.source_fingerprint === 'string' &&
                /^[0-9a-f]{64}$/.test(p.source_fingerprint) &&
                [p.created_ms, p.deadline_ms, p.prepare_ms, p.start_ms].every(Number.isSafeInteger) &&
                p.created_ms >= 0 &&
                p.prepare_ms > 0 &&
                p.prepare_ms <= 0x7fffffff &&
                p.start_ms > 0 &&
                p.start_ms <= 0x7fffffff &&
                p.deadline_ms === row.deadline_ms &&
                Array.isArray(p.members) &&
                p.members.length >= 2 &&
                p.members.length <= 3 &&
                p.members.every(
                    (m) =>
                        uint(m.id) &&
                        m.id > 0 &&
                        uint(m.site) &&
                        m.site > 0 &&
                        m.site <= 3 &&
                        uint(m.lease) &&
                        m.lease > 0 &&
                        typeof m.connection_hash === 'string' &&
                        /^[0-9a-f]{64}$/.test(m.connection_hash),
                ) &&
                new Set(p.members.map((m) => m.id)).size === p.members.length &&
                new Set(p.members.map((m) => m.site)).size === p.members.length &&
                p.members.some((m) => m.id === p.captain) &&
                Array.isArray(p.ready) &&
                new Set(p.ready).size === p.ready.length &&
                p.ready.every((id) => p.members.some((m) => m.id === id)) &&
                (p.status !== 'preparing' || p.deadline_ms === p.created_ms + p.prepare_ms) &&
                (!['countdown', 'handed_off'].includes(p.status) ||
                    (Number.isSafeInteger(p.countdown_ms) &&
                        p.countdown_ms >= p.created_ms &&
                        p.countdown_ms < p.created_ms + p.prepare_ms &&
                        p.deadline_ms === p.countdown_ms + p.start_ms &&
                        p.ready.length === p.members.length)) &&
                (active(p) || (Number.isSafeInteger(p.closed_ms) && p.closed_ms >= p.created_ms)),
            'Saved TeamV2 preparation is malformed',
            ErrorCode.GameConfig,
        )
        return p
    }
    save(p) {
        this.deadlines.invalidate()
        this.teams.requireTransaction()
        this.db
            .prepare(
                `INSERT INTO team_v2_preparations(team_id,status,deadline_ms,payload)VALUES(?,?,?,?)
            ON CONFLICT(team_id)DO UPDATE SET status=excluded.status,deadline_ms=excluded.deadline_ms,payload=excluded.payload`,
            )
            .run(Number(p.team_id), p.status, p.deadline_ms, JSON.stringify(p))
    }
    matches(room, p) {
        return (
            room.captain === p.captain &&
            room.typ === p.typ &&
            same(room.target, p.target) &&
            same(
                [...room.members].sort((a, b) => a.site - b.site).map(({ id, site, lease }) => ({ id, site, lease })),
                p.members.map(({ id, site, lease }) => ({ id, site, lease })),
            ) &&
            p.members.every(
                (m) =>
                    this.teams.isOnline(m.id) &&
                    typeof this.teams.connectionKey(m.id) === 'string' &&
                    hash(this.teams.connectionKey(m.id)) === m.connection_hash,
            )
        )
    }
    checks(c, room, p) {
        ensure(
            compileSharedTeamTarget(this.teams.tables, room).fingerprint === p.source_fingerprint,
            'Shared preparation configuration changed',
            ErrorCode.TeamTargetChanged,
        )
        for (const member of room.members) {
            const state = structuredClone(this.teams.readState(c, member.id))
            ensure(
                !state.entrust?.run &&
                    !state.multiCampaign &&
                    !state.storyCampaign &&
                    !state.cultTrial &&
                    !state.abyssRun,
                'Shared participant entered another challenge',
                ErrorCode.TeamInBattle,
            )
            this.teams.requireTarget(c, room, member.id, state)
        }
    }
    stop(c, room, p, status, reason = reasons.cancel) {
        this.save({ ...p, status, closed_ms: ms(c.now) })
        // Never overwrite an unrelated active run if another authority already
        // changed the lobby. Normal transitions belong to this preparation.
        if (![2, 3].includes(room.state)) return room
        const next = { ...room, state: 1, ready: [] }
        delete next.pre_start_time
        delete next.start_time
        // Reasons5/16 are partial consumers. Install the empty canonical
        // preparation first,then the outcome,as with current target changes.
        const onlineOverride = new Map(room.members.map((member) => [member.id, this.teams.isOnline(member.id)])),
            saved = this.teams.commitRoom(c, next, 0, { onlineOverride })
        this.teams.publish(c, saved, reason, { onlineOverride })
        return saved
    }
    reconcile(c, room, { allowEntry = true } = {}) {
        const p = this.get(room.id)
        if (!active(p)) return room
        if (!this.matches(room, p)) return this.stop(c, room, p, 'changed')
        ensure(
            room.state === (p.status === 'preparing' ? 2 : 3) &&
                same(room.ready, p.ready) &&
                room.pre_start_time === p.created_ms &&
                (p.status !== 'countdown' || room.start_time === p.countdown_ms),
            'TeamV2 preparation projection differs from its ledger',
            ErrorCode.GameConfig,
        )
        try {
            this.checks(c, room, p)
        } catch (error) {
            if (!Number.isInteger(error.code)) throw error
            console.warn(
                '[team-v2-preparation]',
                JSON.stringify({
                    event: 'eligibility-lost',
                    team_id: room.id,
                    code: error.code,
                    message: error.message,
                }),
            )
            return this.stop(c, room, p, 'check_failed')
        }
        if (ms(c.now) < p.deadline_ms) return room
        if (p.status === 'preparing') return this.stop(c, room, p, 'expired', reasons.normal)
        if (!allowEntry || c.id !== room.captain) return room
        ensure(typeof this.enter === 'function', 'Real shared entry adapter is unavailable', ErrorCode.FunctionClosed)
        this.enter(c, room, p)
        const entered = this.teams.roomFor(c.id),
            run = entered?.run_id && this.teams.runs.read(entered.run_id)
        ensure(
            run &&
                entered?.state === 4 &&
                entered.play?.map_id === run.map_id &&
                run.phase === 'loading' &&
                same(
                    run.members.map(({ id, site, lease }) => ({ id, site, lease })),
                    p.members.map(({ id, site, lease }) => ({ id, site, lease })),
                ),
            'Preparation entry did not create a real shared loading run',
            ErrorCode.GameConfig,
        )
        for (const member of run.members) {
            const state = member.id === c.id ? c.state : c.editPlayer(member.id)
            ensure(
                state.sharedTeamRun?.id === run.id &&
                    state.sharedTeamRun.generation === run.generation &&
                    state.sharedTeamRun.lease === member.lease &&
                    state.entrust?.run?.map_id === run.map_id &&
                    state.world.map_id === run.map_id,
                'Preparation entry is missing a bound participant scene',
                ErrorCode.GameConfig,
            )
        }
        this.save({ ...p, status: 'handed_off', closed_ms: ms(c.now) })
        return entered
    }
    startPrepare(c, room) {
        this.teams.requireTransaction()
        ensure(c.id === room.captain, 'Only captain may start TeamV2 preparation', ErrorCode.IsNotMatchTeamLeader)
        ensure(typeof this.enter === 'function', 'Real shared entry adapter is unavailable', ErrorCode.FunctionClosed)
        // The client does not send a second start at countdown zero. Keep
        // actual handoff on the maintenance worker,not on a retrying caller.
        room = this.reconcile(c, room, { allowEntry: false })
        if ([2, 3].includes(room.state)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: room.state === 2 ? reasons.begin : reasons.countdown,
                team: this.teams.snapshot(c, room),
            })
            return room
        }
        this.teams.requireNormal(room)
        this.teams.requireLobby(c)
        ensure(
            !room.run_id && room.members.length >= 2,
            'Shared preparation requires an idle multiplayer roster',
            ErrorCode.TeamWaitStateSync,
        )
        const members = this.teams.changes.participants(room),
            duration = this.durations(),
            prior = this.get(room.id),
            p = {
                version: 1,
                team_id: room.id,
                epoch: (prior?.epoch ?? 0) + 1,
                status: 'preparing',
                captain: room.captain,
                typ: room.typ,
                target: structuredClone(room.target),
                members,
                ready: [],
                created_ms: ms(c.now),
                prepare_ms: duration.prepare,
                start_ms: duration.start,
                deadline_ms: ms(c.now) + duration.prepare,
                source_fingerprint: compileSharedTeamTarget(this.teams.tables, room).fingerprint,
            }
        ensure(uint(p.epoch) && p.epoch > 0, 'TeamV2 preparation generation exhausted', ErrorCode.GameConfig)
        this.checks(c, room, p)
        this.save(p)
        return this.teams.commitRoom(c, { ...room, state: 2, ready: [], pre_start_time: p.created_ms }, reasons.begin)
    }
    prepare(c, room, request) {
        this.teams.requireTransaction()
        ensure(
            request.cancel === undefined || typeof request.cancel === 'boolean',
            'Invalid TeamV2 prepare flag',
            ErrorCode.ReqParamsError,
        )
        const previous = this.get(room.id)
        room = this.reconcile(c, room, { allowEntry: false })
        const p = this.get(room.id)
        if (active(previous) && !active(p)) return room // Commit expiry/change,do not roll it back by throwing afterward.
        ensure(active(p) && [2, 3].includes(room.state), 'No current TeamV2 preparation', ErrorCode.TeamWaitStateSync)
        ensure(
            this.matches(room, p) && p.members.some((m) => m.id === c.id),
            'TeamV2 preparation connection changed',
            ErrorCode.TeamTargetChanged,
        )
        if (request.cancel) return this.stop(c, room, p, 'cancelled')
        if (p.ready.includes(c.id)) {
            this.teams.notify(c, c.id, 'CSProtoTeamV2TeamUpdateNotify', {
                reason: reasons.ready,
                team: this.teams.snapshot(c, room),
                player_id: c.id,
            })
            return room
        }
        ensure(p.status === 'preparing', 'TeamV2 start countdown has already begun', ErrorCode.TeamWaitStateSync)
        p.ready = p.members.filter((m) => m.id === c.id || p.ready.includes(m.id)).map((m) => m.id)
        const all = p.ready.length === p.members.length
        if (all) Object.assign(p, { status: 'countdown', countdown_ms: ms(c.now), deadline_ms: ms(c.now) + p.start_ms })
        this.save(p)
        return this.teams.commitRoom(
            c,
            { ...room, ready: [...p.ready], ...(all ? { state: 3, start_time: p.countdown_ms } : {}) },
            all ? reasons.countdown : reasons.ready,
            { playerId: c.id },
        )
    }
    maintenance(now) {
        const rows = this.deadlines.read(ms(now)),
            packets = []
        if (!rows) return packets
        for (const row of rows) {
            const room = this.teams.getRoom(row.team_id)
            if (!room) continue
            const transact = (apply) =>
                this.teams.store.transact(
                    room.captain,
                    0,
                    (state, tx) => {
                        const output = [],
                            c = {
                                id: room.captain,
                                state,
                                now,
                                tables: this.teams.tables,
                                editPlayer: tx.editPlayer,
                                combatSessionId: this.teams.connectionKey(room.captain),
                                sharedTeamRuns: this.teams.runs,
                                pushBefore: (name, value) =>
                                    output.push(this.teams.encodeNotice(name, value, room.captain)),
                                pushTo: (id, name, value) => output.push(this.teams.encodeNotice(name, value, id)),
                            }
                        apply(c, this.teams.getRoom(room.id))
                        return output
                    },
                    { skipUnchanged: true },
                )
            let batch
            try {
                batch = transact((c, current) => this.reconcile(c, current))
            } catch (error) {
                // Rollback the complete multi-account entry first. A second
                // transaction can then cancel preparation without preserving
                // a partial scene move or endlessly retrying a broken entry.
                console.warn(
                    '[team-v2-preparation]',
                    JSON.stringify({
                        event: 'entry-aborted',
                        team_id: room.id,
                        code: error.code ?? ErrorCode.GameConfig,
                        message: error.message,
                    }),
                )
                batch = transact((c, current) => {
                    const p = this.get(room.id)
                    if (current && active(p)) this.stop(c, current, p, 'check_failed', reasons.normal)
                })
            }
            packets.push(...batch)
        }
        this.deadlines.refresh()
        return packets
    }
}
