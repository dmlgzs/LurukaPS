import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { compileSharedTeamTarget } from './team-v2-run-target.js'
import { currentMapMember, currentMapFormation, currentMapPet } from './current-map-member.js'
import { currentMapMemberAttribute } from './current-map-attributes.js'
import { currentWorldPlayer, currentWorldActorInfo, currentOtherPlayerInfo } from './current-world-player.js'
import {
    entrustMultiSnapshot,
    settleEntrustVictory,
    refreshSharedEntrustChest,
    entrustChestSnapshot,
    entrustChestGivenUp,
} from './entrust.js'
import { materialDungeonSnapshot } from './material-dungeons.js'
import { materialStoryPlan } from './multiple-material-story.js'
import { reduceSharedCombatReport } from './team-v2-combat-report.js'
import { u64 } from './combat-state.js'
import { sharedSkillProgram, reduceSharedSkillSync } from './team-v2-skill-sync.js'
import {
    createSharedBullets,
    changeSharedBullets,
    requestSharedRebound,
    confirmSharedRebound,
} from './team-v2-bullets.js'
import { createSharedSummon, removeSharedSummon, sharedSummonAppearance } from './team-v2-summons.js'
import { finishEnemyGroupRelations, clearBattleActorRelations } from './handlers/world-combat.js'
import {
    activeSharedMembers,
    validateSharedDepartures,
    sharedConnectionHash,
    knownSharedConnection,
    validateSharedConnections,
} from './team-v2-participants.js'
import { currentTimeoutFailure, currentTimeoutDeadline } from './current-dungeon-failure.js'
import { deadlineQuery } from './deadline-query.js'
import { syncEntrust, exitEntrust, startEntrust } from './handlers/entrust.js'
import { restoreDungeonRestartHeroes } from './actor-revival.js'
import {
    sharedEncounterBlueprint,
    newSharedEncounter,
    validateSharedEncounter,
    requireFreshSharedEntry,
    sharedEncounterObjects,
} from './team-v2-encounter.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const positive = (value) => uint(value) && value > 0
const key = (value) => typeof value === 'string' && value.length > 0
const digest = (value) => createHash('sha256').update(value).digest('hex')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Shared-run authority,not a public Start backend. Prepared entry and live
// replication have their own adapters;exit/failure/new-connection lifecycle
// still gates connecting TeamV2Service.backend.
export class TeamV2RunLedger {
    constructor(teams) {
        this.teams = teams
        this.store = teams.store
        this.db = teams.store.db
        this.db.exec(`CREATE TABLE IF NOT EXISTS team_v2_runs (
    id TEXT PRIMARY KEY, team_id INTEGER NOT NULL, generation INTEGER NOT NULL,
    revision INTEGER NOT NULL, phase TEXT NOT NULL, payload TEXT NOT NULL,
    UNIQUE(team_id,generation)
  ); CREATE INDEX IF NOT EXISTS team_v2_runs_team ON team_v2_runs(team_id);
  CREATE INDEX IF NOT EXISTS team_v2_runs_phase ON team_v2_runs(phase);
  CREATE TABLE IF NOT EXISTS team_v2_run_timers(run_id TEXT PRIMARY KEY,due_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS team_v2_run_timers_due ON team_v2_run_timers(due_at);`)
        this.routingVersion = this.db.prepare(`SELECT r.id,r.revision,
          v.id AS run_id,v.revision AS run_revision,v.phase
          FROM team_v2_members m JOIN team_v2_rooms r ON r.id=m.team_id
          LEFT JOIN team_v2_runs v ON v.id=json_extract(r.payload,'$.run_id')
          WHERE m.player_id=?`)
        this.routeDiagnostics = new Set()
        this.pendingEntries = new Map()
        this.timersInitialized = false
        this.timerDiagnostics = new Set()
        this.deadlines = deadlineQuery(
            this.db,
            'SELECT run_id,due_at FROM team_v2_run_timers WHERE due_at<=? ORDER BY due_at,run_id',
            'SELECT MIN(due_at) FROM team_v2_run_timers',
        )
    }
    read(id) {
        ensure(
            typeof id === 'string' && /^team-v2-run:[1-9]\d*$/.test(id),
            'Malformed shared run identity',
            ErrorCode.GameConfig,
        )
        const stored = this.db
            .prepare(
                'SELECT id,CAST(team_id AS TEXT) AS team_id,generation,revision,phase,payload FROM team_v2_runs WHERE id=?',
            )
            .get(id)
        if (!stored) return null
        let run
        try {
            run = JSON.parse(stored.payload)
        } catch {
            ensure(false, 'Corrupt shared run JSON', ErrorCode.GameConfig)
        }
        ensure(
            run?.schema_version === 1 &&
                run.id === id &&
                run.team_id === String(stored.team_id) &&
                run.generation === stored.generation &&
                run.revision === stored.revision &&
                run.phase === stored.phase &&
                positive(run.generation) &&
                positive(run.revision) &&
                ['admitting', 'loading', 'playing', 'complete', 'failed', 'closed'].includes(run.phase) &&
                positive(run.captain) &&
                positive(run.map_id) &&
                Array.isArray(run.members) &&
                run.members.length >= 1 &&
                run.members.length <= 3,
            'Corrupt shared run header',
            ErrorCode.GameConfig,
        )
        ensure(
            run.members.every(
                (m, i) =>
                    positive(m.id) &&
                    positive(m.site) &&
                    positive(m.lease) &&
                    m.site <= 3 &&
                    (i === 0 || run.members[i - 1].site < m.site) &&
                    /^[0-9a-f]{64}$/.test(m.admission_connection_hash),
            ) &&
                new Set(run.members.map((m) => m.id)).size === run.members.length &&
                run.members.some((m) => m.id === run.captain),
            'Corrupt shared run roster',
            ErrorCode.GameConfig,
        )
        validateSharedDepartures(run)
        for (const member of run.members) validateSharedConnections(member)
        if (run.settlement_options !== undefined) {
            ensure(
                run.settlement_options &&
                    typeof run.settlement_options === 'object' &&
                    !Array.isArray(run.settlement_options) &&
                    Object.keys(run.settlement_options).length <= run.members.length,
                'Shared settlement options are malformed',
                ErrorCode.GameConfig,
            )
            for (const [id, row] of Object.entries(run.settlement_options)) {
                const member = run.members.find((value) => String(value.id) === id)
                ensure(
                    member &&
                        row &&
                        typeof row.stay === 'boolean' &&
                        uint(row.at) &&
                        row.at >= run.created_at &&
                        positive(row.entry_instance_id) &&
                        knownSharedConnection(member, row.connection_hash) &&
                        (!run.departures?.[id] || run.departures[id].entry_instance_id === row.entry_instance_id),
                    'Shared settlement option is detached from its participant',
                    ErrorCode.GameConfig,
                )
            }
        }
        for (const reference of [run.restart_of, run.restart_to])
            ensure(
                reference === undefined ||
                    (typeof reference === 'string' && /^team-v2-run:[1-9]\d*$/.test(reference) && reference !== run.id),
                'Shared restart reference is malformed',
                ErrorCode.GameConfig,
            )
        if (run.restart_entries !== undefined)
            ensure(
                run.phase === 'closed' &&
                    run.restart_to &&
                    Object.keys(run.restart_entries).length === activeSharedMembers(run).length &&
                    activeSharedMembers(run).every((member) => {
                        const entry = run.restart_entries[member.id]
                        return (
                            entry &&
                            positive(entry.instance_id) &&
                            entry.map_id === run.map_id &&
                            [3, 4].includes(entry.status)
                        )
                    }),
                'Shared restart archive is detached from its terminal run',
                ErrorCode.GameConfig,
            )
        if (run.player_agents !== undefined) {
            const agents = run.player_agents
            ensure(
                agents &&
                    typeof agents === 'object' &&
                    !Array.isArray(agents) &&
                    Object.keys(agents).length === run.members.length &&
                    run.members.every(
                        (member) =>
                            typeof agents[member.id] === 'string' &&
                            /^[1-9]\d*$/.test(agents[member.id]) &&
                            BigInt(agents[member.id]) <= 0xffffffffn,
                    ) &&
                    new Set(Object.values(agents)).size === run.members.length,
                'Saved shared player-agent identities are malformed',
                ErrorCode.GameConfig,
            )
        }
        const compiled = compileSharedTeamTarget(this.teams.tables, { typ: run.typ, target: run.target })
        ensure(
            compiled.fingerprint === run.source_fingerprint && compiled.route.scene.id === run.map_id,
            'Shared run configuration changed',
            ErrorCode.GameConfig,
        )
        if (run.failure !== undefined) {
            const failure = run.failure
            ensure(
                failure?.version === 1 &&
                    failure.reason === 'timeout' &&
                    failure.result === 4 &&
                    ['failed', 'closed'].includes(run.phase) &&
                    failure.expression === compiled.route.dungeon.failCondition &&
                    failure.started_at === run.encounter?.battle_start_time &&
                    uint(failure.at) &&
                    run.encounter?.failed_at === failure.at &&
                    !run.encounter.control &&
                    currentTimeoutFailure(this.teams.tables, compiled.route.dungeon, failure.started_at, failure.at)
                        .met === true,
                'Saved shared failure has no current timeout proof',
                ErrorCode.GameConfig,
            )
        }
        ensure(run.phase !== 'failed' || run.failure, 'Failed shared run has no failure receipt', ErrorCode.GameConfig)
        if (run.encounter)
            validateSharedEncounter(run, sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length))
        return run
    }
    requireCurrent(c) {
        const room = this.teams.roomFor(c.id)
        ensure(room?.run_id, 'No shared run for current team', ErrorCode.NotInMultiCampaign)
        const run = this.#runForRoom(room)
        const member = run.members.find((m) => m.id === c.id),
            connection = this.pendingEntries.get(c.id) ?? this.teams.connectionKey(c.id)
        ensure(
            member &&
                key(c.combatSessionId) &&
                c.combatSessionId === connection &&
                sharedConnectionHash(member) === digest(connection),
            'Shared run connection admission changed',
            ErrorCode.TeamTargetChanged,
        )
        return { room, run, member }
    }
    #runForRoom(room) {
        ensure(room?.run_id, 'Shared run room is unavailable', ErrorCode.NotInMultiCampaign)
        const run = this.read(room.run_id),
            current = new Map(room.members.map((member) => [member.id, member]))
        ensure(
            run &&
                run.team_id === room.id &&
                run.generation === room.run_generation &&
                room.revision >= run.team_revision &&
                room.typ === run.typ &&
                same(room.target, run.target) &&
                run.captain === room.captain &&
                room.members.every((member) =>
                    run.members.some(
                        (entry) => entry.id === member.id && entry.site === member.site && entry.lease === member.lease,
                    ),
                ) &&
                activeSharedMembers(run).every(
                    (entry) =>
                        current.get(entry.id)?.site === entry.site && current.get(entry.id)?.lease === entry.lease,
                ),
            'Shared run no longer matches its authoritative team',
            ErrorCode.TeamTargetChanged,
        )
        return run
    }
    #membershipExitAuthority(c, requester) {
        const room = this.teams.requireRoom(requester, this.teams.roomFor(c.id)?.id, {
                captain: requester.id !== c.id,
            }),
            run = this.#runForRoom(room),
            member = run.members.find((entry) => entry.id === c.id)
        ensure(
            room.state === 4 && member && !run.departures?.[c.id],
            'Membership exit has no active admitted scene',
            ErrorCode.TeamTargetChanged,
        )
        const definition = compileSharedTeamTarget(this.teams.tables, room).definition
        this.#requireSceneBinding(c.state, run, member, definition)
        return { room, run, member }
    }
    exitMembers(c, room, ids, { dismiss = false } = {}) {
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Membership scene cleanup requires an atomic transaction',
            ErrorCode.GameConfig,
        )
        this.teams.requireRoom(c, room.id, { captain: dismiss || ids.some((id) => id !== c.id) })
        const run = this.#runForRoom(room),
            states = c.sharedTeamStates ?? new Map()
        states.set(c.id, c.state)
        c.sharedTeamStates = states
        for (const id of ids) {
            ensure(
                room.members.some((member) => member.id === id),
                'Membership cleanup target is unavailable',
                ErrorCode.NotInMatchTeam,
            )
            if (run.departures?.[id]) continue
            const state = id === c.id ? c.state : c.editPlayer(id),
                emit = (name, value) => this.teams.notify(c, id, name, value)
            states.set(id, state)
            const target = {
                ...c,
                id,
                state,
                previousMapId: state.world.map_id,
                sharedTeamStates: states,
                combatSessionId: this.teams.connectionKey(id),
                pushBefore: emit,
                push: emit,
                pushTo: (recipient, name, value) => this.teams.notify(c, recipient, name, value),
            }
            // Membership authority permits account/leader removal;it does
            // not fabricate admission for an offline or replaced connection.
            this.exitScene(target, exitEntrust, { membershipAuthority: c, handoff: !dismiss })
        }
        return this.teams.getRoom(room.id)
    }
    #visible(member) {
        return this.teams.isOnline(member.id) || this.pendingEntries.has(member.id)
    }
    #readyConnection(run, member) {
        const report = run.encounter?.proxy_reports?.[member.id]
        return (
            this.teams.isOnline(member.id) &&
            digest(this.teams.connectionKey(member.id) ?? '') === sharedConnectionHash(member) &&
            report?.connection_hash === sharedConnectionHash(member)
        )
    }
    #suspendControl(run, id, encounter, now) {
        const previous = encounter.control
        if (!previous || previous.player_id !== id) return null
        encounter.control_history = { ...encounter.control_history, [previous.object_id]: { ...previous } }
        const next = activeSharedMembers(run).find((member) => member.id !== id && this.#readyConnection(run, member))
        encounter.control = null
        if (next) {
            ensure(positive((encounter.control_epoch ?? 0) + 1), 'Shared control epoch exhausted', ErrorCode.GameConfig)
            encounter.control_epoch++
            encounter.control = {
                ...previous,
                player_id: next.id,
                lease: next.lease,
                connection_hash: sharedConnectionHash(next),
                epoch: encounter.control_epoch,
                granted_at: now,
            }
            encounter.control_history[previous.object_id] = { ...encounter.control }
            delete encounter.pending_control
        } else encounter.pending_control = previous.object_id
        return previous
    }
    #notifyControl(c, encounter, previous) {
        if (!previous) return
        const root = ((3n << 56n) | BigInt(previous.object_id)).toString()
        this.teams.notify(c, previous.player_id, 'SCProtoControlChangeByDelNtf', { agent_uid: root })
        if (encounter.control) {
            this.teams.notify(c, encounter.control.player_id, 'CSProtoObjBattleInfoSync', {
                infos: Object.values(encounter.entities).map((row) => ({
                    uuid: row.uuid,
                    hp: row.hp,
                    sp: row.sp,
                    alive_state: row.alive_state,
                    final_blow_guid: row.final_blow_guid ?? '0',
                    reason: 1,
                })),
            })
            this.teams.notify(c, encounter.control.player_id, 'SCProtoControlChangeByAddNtf', {
                agent_uid: root,
                cli_data: { uuid: root },
            })
        }
    }
    withSessionEntry(c, build) {
        const ref = c.state.sharedTeamRun
        if (!ref) return build()
        ensure(
            this.db.inTransaction && key(c.combatSessionId) && !this.pendingEntries.has(c.id),
            'Shared session entry requires one authenticated transaction',
            ErrorCode.GameConfig,
        )
        const room = this.teams.roomFor(c.id),
            run = this.#runForRoom(room),
            member = run.members.find((row) => row.id === c.id),
            definition = compileSharedTeamTarget(this.teams.tables, room).definition
        ensure(
            member && !run.departures?.[c.id],
            'Departed participant cannot silently rejoin',
            ErrorCode.TeamTargetChanged,
        )
        this.#requireSceneBinding(c.state, run, member, definition)
        const hash = digest(c.combatSessionId),
            current = sharedConnectionHash(member)
        ensure(
            hash === current || !knownSharedConnection(member, hash),
            'Expired connection cannot be re-admitted',
            ErrorCode.TeamTargetChanged,
        )
        this.pendingEntries.set(c.id, c.combatSessionId)
        try {
            if (hash !== current) {
                ensure(run.encounter, 'Shared reconnect encounter is unavailable', ErrorCode.GameConfig)
                const hashes = [...(member.connection_hashes ?? [member.admission_connection_hash]), hash]
                ensure(hashes.length <= 1024, 'Shared connection history capacity exceeded', ErrorCode.FunctionClosed)
                const members = run.members.map((row) =>
                        row.id === c.id ? { ...row, connection_hashes: hashes } : row,
                    ),
                    encounter = structuredClone(run.encounter),
                    next = { ...run, members }
                delete encounter.proxy_reports[c.id]
                for (const row of Object.values(encounter.skill_sync ?? {}))
                    if (row.controller_id === c.id) delete row.active
                for (const row of Object.values(encounter.bullets ?? {}))
                    if (row.rebound?.status === 'pending' && (row.owner_id === c.id || row.rebound.requester === c.id))
                        row.rebound.status = 'cancelled'
                const control = encounter.control,
                    staleController =
                        control &&
                        (!this.teams.isOnline(control.player_id) ||
                            digest(this.teams.connectionKey(control.player_id) ?? '') !== control.connection_hash),
                    previous = this.#suspendControl(next, staleController ? control.player_id : c.id, encounter, c.now)
                // A process restart has no old socket-close callback. An absent
                // controller is suspended even when another member logs in first.
                if (previous)
                    for (const row of Object.values(encounter.skill_sync ?? {}))
                        if (row.controller_id === previous.player_id) delete row.active
                this.#save(run, { ...next, encounter })
                this.#notifyControl(c, encounter, previous)
            }
            return build()
        } finally {
            this.pendingEntries.delete(c.id)
        }
    }
    onPresence(c, room, online) {
        if (online || !room.run_id || !c.state.sharedTeamRun) return
        ensure(!this.teams.isOnline(c.id), 'Shared offline event is not current', ErrorCode.GameConfig)
        const run = this.#runForRoom(room),
            member = run.members.find((row) => row.id === c.id)
        if (!member || run.departures?.[c.id] || !run.encounter) return
        this.#requireSceneBinding(c.state, run, member, compileSharedTeamTarget(this.teams.tables, room).definition)
        const encounter = structuredClone(run.encounter)
        delete encounter.proxy_reports[c.id]
        for (const row of Object.values(encounter.skill_sync ?? {})) if (row.controller_id === c.id) delete row.active
        const previous = this.#suspendControl(run, c.id, encounter, c.now)
        this.#save(run, { ...run, encounter })
        for (const other of activeSharedMembers(run))
            if (other.id !== c.id && this.teams.isOnline(other.id) && run.player_agents?.[c.id])
                this.teams.notify(c, other.id, 'SCProtoObjDisappearNtf', { agent_uid: run.player_agents[c.id] })
        this.#notifyControl(c, encounter, previous)
    }
    admit(c, room, { states: preparedStates, publishRoom = true } = {}) {
        ensure(
            this.db.inTransaction && (preparedStates === undefined || preparedStates instanceof Map),
            'Shared admission requires an atomic multi-account transaction',
            ErrorCode.GameConfig,
        )
        const authority = this.teams.requireRoom(c, room.id, { captain: true })
        ensure(
            authority.revision === room.revision,
            'Shared team admission revision changed',
            ErrorCode.TeamWaitStateSync,
        )
        room = authority
        ensure(room.captain === c.id, 'Only captain can admit a shared run', ErrorCode.IsNotMatchTeamLeader)
        ensure(
            room.state === 3 && !room.run_id,
            'Shared run must start from admitted PRE_START',
            ErrorCode.TeamInBattle,
        )
        ensure(
            Array.isArray(room.ready) &&
                room.members.length >= 2 &&
                new Set(room.ready).size === room.members.length &&
                room.members.every((m) => room.ready.includes(m.id)),
            'Shared participants are not all ready',
            ErrorCode.TeamWaitStateSync,
        )
        ensure(
            key(c.combatSessionId) && c.combatSessionId === this.teams.connectionKey(c.id),
            'Shared admission caller connection changed',
            ErrorCode.TeamTargetChanged,
        )
        const compiled = compileSharedTeamTarget(c.tables, room),
            states = new Map(),
            members = []
        for (const member of [...room.members].sort((a, b) => a.site - b.site)) {
            ensure(this.teams.isOnline(member.id), 'Shared participant is offline', ErrorCode.PlayerNotOnline)
            const connection = this.teams.connectionKey(member.id)
            ensure(key(connection), 'Shared participant has no current connection', ErrorCode.PlayerNotOnline)
            const state =
                member.id === c.id ? c.state : (preparedStates?.get(member.id) ?? this.store.load(member.id).state)
            ensure(
                !state.entrust?.run &&
                    !state.multiCampaign &&
                    !state.storyCampaign &&
                    !state.cultTrial &&
                    !state.abyssRun,
                'Shared participant is already in a dungeon',
                ErrorCode.TeamInBattle,
            )
            this.teams.requireTarget(c, room, member.id, state)
            states.set(member.id, state)
            members.push({
                id: member.id,
                site: member.site,
                lease: member.lease,
                admission_connection_hash: digest(connection),
            })
        }
        return this.#insertAdmission(c, room, compiled, states, members, { publishRoom })
    }
    #insertAdmission(c, room, compiled, states, members, { publishRoom = false, restartOf } = {}) {
        const generation = (room.run_generation ?? 0) + 1
        ensure(positive(generation) && uint(c.now), 'Shared run generation/clock exhausted', ErrorCode.GameConfig)
        const id = 'team-v2-run:' + this.store.nextSequence('team-v2-run', 0xffffffff)
        const run = {
            schema_version: 1,
            id,
            team_id: room.id,
            team_revision: room.revision + 1,
            generation,
            revision: 1,
            phase: 'admitting',
            captain: room.captain,
            typ: room.typ,
            target: structuredClone(room.target),
            map_id: compiled.route.scene.id,
            source_fingerprint: compiled.fingerprint,
            members,
            created_at: c.now,
            ...(restartOf ? { restart_of: restartOf } : {}),
        }
        // This records an internal admission reference only. It does not set PLAY,
        // publish9510, move players or invent a ready/controller transition.
        const saved = this.teams.commitRoom(c, { ...room, run_id: id, run_generation: generation }, 0, {
            states,
            publish: publishRoom,
        })
        ensure(
            saved.revision === run.team_revision,
            'Shared admission room revision changed unexpectedly',
            ErrorCode.GameConfig,
        )
        this.db
            .prepare('INSERT INTO team_v2_runs(id,team_id,generation,revision,phase,payload) VALUES(?,?,?,?,?,?)')
            .run(id, room.id, generation, run.revision, run.phase, JSON.stringify(run))
        return { run, room: saved, states, compiled }
    }
    restartScene(c) {
        const { room, run } = this.requireScene(c)
        ensure(c.id === room.captain, 'Only captain may restart a shared dungeon', ErrorCode.IsNotMatchTeamLeader)
        if (run.phase === 'loading' && run.restart_of) {
            const parent = this.read(run.restart_of)
            ensure(
                parent?.restart_to === run.id &&
                    parent.phase === 'closed' &&
                    parent.team_id === run.team_id &&
                    parent.generation + 1 === run.generation,
                'Shared restart receipt is detached from its predecessor',
                ErrorCode.GameConfig,
            )
            return {} // The empty11850 has no client round field.
        }
        ensure(
            ['failed', 'complete'].includes(run.phase),
            'Shared dungeon is not at a retryable settlement',
            ErrorCode.DungeonNotIn,
        )
        ensure(
            !Object.keys(run.settlement_options ?? {}).length,
            'Settlement exit has already been selected;regroup in the lobby before another round',
            ErrorCode.TeamWaitStateSync,
        )
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared restart requires an atomic participant transaction',
            ErrorCode.GameConfig,
        )
        const members = activeSharedMembers(run),
            compiled = compileSharedTeamTarget(this.teams.tables, room),
            states = new Map(),
            entries = {}
        ensure(
            members.length === room.members.length &&
                members.length >= 2 &&
                room.members.every((member) => member.play === true),
            'Shared restart requires the whole current team to remain in the scene',
            ErrorCode.TeamWaitStateSync,
        )
        for (const member of members) {
            ensure(this.teams.isOnline(member.id), 'Shared restart participant is offline', ErrorCode.PlayerNotOnline)
            ensure(
                digest(this.teams.connectionKey(member.id) ?? '') === sharedConnectionHash(member),
                'Shared restart participant connection changed',
                ErrorCode.TeamTargetChanged,
            )
            ensure(
                this.#readyConnection(run, member),
                'Shared restart participant has not reported its current proxy',
                ErrorCode.TeamWaitStateSync,
            )
            const state = member.id === c.id ? c.state : c.editPlayer(member.id)
            this.#requireSceneBinding(state, run, member, compiled.definition)
            this.teams.requireTarget(c, room, member.id, state)
            if (run.phase === 'complete') {
                this.#validatePersonalVictory(state, run)
                const own = state.entrust.run,
                    chest = compiled.route.chest,
                    start = own.chest_ready_time ?? own.end_time
                ensure(
                    own.chest_claimed ||
                        entrustChestGivenUp(this.teams.tables, own) ||
                        (uint(start) && positive(chest.time) && c.now >= start + chest.time),
                    'A participant still has an unresolved stamina chest',
                    ErrorCode.TeamWaitStateSync,
                )
            } else
                ensure(
                    state.entrust.run.status === 4 && state.entrust.run.shared_failure?.id === run.id,
                    'Shared retry has no matching personal failure',
                    ErrorCode.GameConfig,
                )
            entries[member.id] = structuredClone(state.entrust.run)
            states.set(member.id, state)
        }
        c.sharedTeamStates = states
        const plans = []
        const oldObjects = [
                ...new Set([
                    ...Object.values(run.player_agents ?? {}),
                    ...Object.keys(run.encounter.entities),
                    ...Object.keys(run.encounter.summons ?? {}),
                ]),
            ],
            oldBullets = Object.values(run.encounter.bullets ?? {}).filter((row) => !row.removed)
        for (const member of members) {
            if (oldBullets.length)
                this.teams.notify(c, member.id, 'CSProtoBulletActionChangeSync', {
                    action_info: oldBullets.map((row) => ({
                        unit_id: row.unit_id,
                        bullet_id: row.info.bullet_id,
                        action_type: 3,
                    })),
                    op_time: String(
                        oldBullets.reduce(
                            (latest, row) => {
                                const stamp = BigInt(row.action_time ?? row.create_op_time)
                                return stamp > latest ? stamp : latest
                            },
                            BigInt(c.now) * 1000n,
                        ),
                    ),
                })
            if (oldObjects.length)
                this.teams.notify(c, member.id, 'SCProtoBatchObjDisappearNtf', {
                    obj: oldObjects.map((agent_uid) => ({ agent_uid })),
                })
        }
        for (const member of members) {
            const state = states.get(member.id),
                emit = (name, value) => this.teams.notify(c, member.id, name, value),
                context = {
                    ...c,
                    id: member.id,
                    state,
                    previousMapId: state.world.map_id,
                    combatSessionId: this.teams.connectionKey(member.id),
                    sharedTeamRuns: this,
                    sharedTeamStates: states,
                    combatSnapshotsHandled: false,
                    pushBefore: emit,
                    push: emit,
                }
            // All drafts are restored to their new identity before publishers
            // read any shared scene. No private scene is emitted in between.
            delete state.sharedTeamRun
            restoreDungeonRestartHeroes(context)
            plans.push(
                startEntrust(context, compiled.definition.configId, true, compiled.definition.kind, {
                    deferPublish: true,
                }),
            )
            state.entrust.run.restart_of = entries[member.id].instance_id
        }
        const staged = this.teams.commitRoom(c, { ...room, state: 3, ready: members.map((member) => member.id) }, 0, {
                states,
                publish: false,
            }),
            admission = this.#insertAdmission(
                c,
                staged,
                compiled,
                states,
                members.map((member) => ({
                    id: member.id,
                    site: member.site,
                    lease: member.lease,
                    admission_connection_hash: digest(this.teams.connectionKey(member.id)),
                })),
                { restartOf: run.id },
            ),
            bound = this.bindScenes(c)
        this.#save(run, { ...run, phase: 'closed', restart_to: admission.run.id, restart_entries: entries })
        const saved = this.teams.commitRoom(
            c,
            {
                ...bound.room,
                state: 4,
                ready: [],
                members: bound.room.members.map((member) => ({ ...member, play: true })),
                play: {
                    map_id: bound.run.map_id,
                    line_id: entrustMultiSnapshot(states.get(c.id).entrust.run, bound.run.members.length).line_id,
                },
            },
            0,
            { states, publish: false },
        )
        for (const plan of plans) plan.publishDungeon()
        this.teams.publish(c, saved, 0, { states })
        //11850 promises a same-scene restart. Use the existing49 re-entry
        // publisher rather than the initial reason8/loading-to-another-scene.
        for (const plan of plans) {
            plan.publishScene()
            plan.publishBattle()
        }
        return {}
    }
    setSettlementOption(c, stay) {
        const { run } = this.requireScene(c)
        ensure(
            uint(c.now) && c.now >= run.created_at,
            'Shared settlement choice clock is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            !stay || ['complete', 'failed'].includes(run.phase),
            'Stay selection requires a settlement',
            ErrorCode.TeamWaitStateSync,
        )
        if (run.phase === 'complete') this.#validatePersonalVictory(c.state, run)
        const previous = run.settlement_options?.[c.id],
            instance = c.state.entrust.run.instance_id
        ensure(
            !previous || previous.entry_instance_id === instance,
            'Saved settlement choice has a different instance',
            ErrorCode.GameConfig,
        )
        const choice =
            previous?.stay === stay
                ? previous
                : {
                      stay,
                      at: c.now,
                      entry_instance_id: instance,
                      connection_hash: sharedConnectionHash(run.members.find((member) => member.id === c.id)),
                  }
        if (choice !== previous)
            this.#save(run, { ...run, settlement_options: { ...run.settlement_options, [c.id]: choice } })
        c.state.lastDungeonTeamOption = {
            version: 1,
            stay,
            instance_id: instance,
            shared_run_id: run.id,
            generation: run.generation,
        }
        for (const member of activeSharedMembers(run))
            if (this.#readyConnection(run, member))
                this.teams.notify(c, member.id, 'CSProtoMultiCampaignSetTeamOptionSync', { player_id: c.id, stay })
    }
    settlementSnapshots(c) {
        const { run } = this.requireScene(c)
        return run.members
            .filter((member) => run.settlement_options?.[member.id])
            .map((member) => ({
                player_id: member.id,
                stay: run.settlement_options[member.id].stay,
            }))
    }
    #save(run, next) {
        ensure(this.db.inTransaction, 'Shared run update requires an atomic transaction', ErrorCode.GameConfig)
        ensure(run.revision < 0xffffffff, 'Shared run revision exhausted', ErrorCode.GameConfig)
        const saved = { ...next, revision: run.revision + 1 }
        const result = this.db
            .prepare('UPDATE team_v2_runs SET revision=?,phase=?,payload=? WHERE id=? AND revision=?')
            .run(saved.revision, saved.phase, JSON.stringify(saved), run.id, run.revision)
        ensure(result.changes === 1, 'Shared run revision changed', ErrorCode.TeamWaitStateSync)
        if (saved.phase !== run.phase || saved.encounter?.battle_start_time !== run.encounter?.battle_start_time)
            this.#armTimeout(saved)
        return saved
    }
    #armTimeout(run) {
        this.deadlines.invalidate()
        const compiled = compileSharedTeamTarget(this.teams.tables, { typ: run.typ, target: run.target }),
            due =
                run.phase === 'playing' && run.encounter?.battle_start_time !== undefined
                    ? currentTimeoutDeadline(this.teams.tables, compiled.route.dungeon, run.encounter.battle_start_time)
                    : null
        if (due === null) this.db.prepare('DELETE FROM team_v2_run_timers WHERE run_id=?').run(run.id)
        else
            this.db
                .prepare(
                    'INSERT INTO team_v2_run_timers(run_id,due_at) VALUES (?,?) ON CONFLICT(run_id) DO UPDATE SET due_at=excluded.due_at',
                )
                .run(run.id, due)
    }
    #timerError(id, error) {
        if (this.timerDiagnostics.has(id) || this.timerDiagnostics.size >= 64) return
        this.timerDiagnostics.add(id)
        console.warn(
            '[team-v2-run]',
            JSON.stringify({
                event: 'timeout-maintenance-error',
                run_id: id,
                code: error.code ?? ErrorCode.GameConfig,
                message: error.message,
            }),
        )
    }
    maintenance(now) {
        ensure(
            uint(now) && !this.db.inTransaction,
            'Shared maintenance requires an independent clock transaction',
            ErrorCode.GameConfig,
        )
        if (!this.timersInitialized) {
            // One startup reconciliation of pre-worker runs. Repeated idle ticks
            // query only the indexed deadline table,not every profile/encounter.
            for (const row of this.db.prepare("SELECT id FROM team_v2_runs WHERE phase='playing'").all())
                try {
                    this.#armTimeout(this.read(row.id))
                } catch (error) {
                    this.#timerError(row.id, error)
                }
            this.timersInitialized = true
        }
        const packets = [],
            timers = this.deadlines.read(now)
        if (!timers) return packets
        for (const timer of timers) {
            try {
                const initial = this.read(timer.run_id)
                if (!initial || initial.phase !== 'playing') {
                    this.db.prepare('DELETE FROM team_v2_run_timers WHERE run_id=?').run(timer.run_id)
                    continue
                }
                const member = activeSharedMembers(initial)[0]
                ensure(member, 'Shared timer has no active participant', ErrorCode.GameConfig)
                const batch = this.store.transact(
                    member.id,
                    0,
                    (state, tx) => {
                        const room = this.teams.getRoom(initial.team_id),
                            run = this.#runForRoom(room),
                            compiled = compileSharedTeamTarget(this.teams.tables, room),
                            output = [],
                            c = {
                                id: member.id,
                                state,
                                now,
                                tables: this.teams.tables,
                                editPlayer: tx.editPlayer,
                                sharedTeamRuns: this,
                                pushBefore: (name, value) =>
                                    output.push(this.teams.encodeNotice(name, value, member.id)),
                                pushTo: (id, name, value) => output.push(this.teams.encodeNotice(name, value, id)),
                            }
                        ensure(
                            run.id === timer.run_id &&
                                currentTimeoutDeadline(
                                    this.teams.tables,
                                    compiled.route.dungeon,
                                    run.encounter.battle_start_time,
                                ) === timer.due_at,
                            'Shared timeout deadline is detached from its run',
                            ErrorCode.GameConfig,
                        )
                        // System maintenance can close a verified scene offline;
                        // it cannot issue a battle grant or impersonate a socket.
                        this.#requireSceneBinding(state, run, member, compiled.definition)
                        this.#timeoutFailure(c, room, run, false)
                        return output
                    },
                    { skipUnchanged: true },
                )
                packets.push(...batch)
            } catch (error) {
                this.#timerError(timer.run_id, error)
            }
        }
        this.deadlines.refresh()
        return packets
    }
    #allocatePlayerAgents(run) {
        ensure(this.db.inTransaction, 'Shared player-agent allocation requires a transaction', ErrorCode.GameConfig)
        try {
            // LOCAL opaque positive-u32 namespace. Current admitted world
            // object GUIDs carry a nonzero fight type in their upper bits.
            // Allocate once per run/player,never from a changing control hero.
            return Object.fromEntries(
                run.members.map((member) => [
                    member.id,
                    String(this.store.nextSequence('team-v2-player-agent', 0xffffffff)),
                ]),
            )
        } catch (error) {
            ensure(false, `Shared player-agent allocation failed: ${error.message}`, ErrorCode.GameConfig)
        }
    }
    // Called only after the real entry adapter has prepared every participant's
    // current material/weekly scene in this same Store transaction. It does not
    // create a scene, emit PLAY, share NPCs or mark a participant loaded.
    bindScenes(c) {
        const { room, run } = this.requireCurrent(c)
        ensure(c.id === run.captain, 'Only the captain may bind a shared entry', ErrorCode.IsNotMatchTeamLeader)
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared scene binding requires editable participant drafts',
            ErrorCode.GameConfig,
        )
        ensure(
            room.state === 3 && run.phase === 'admitting',
            'Shared scene binding is not in its admission phase',
            ErrorCode.TeamInBattle,
        )
        const compiled = compileSharedTeamTarget(c.tables, room),
            { definition } = compiled,
            blueprint = sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length),
            states = new Map()
        for (const member of run.members) {
            const state = member.id === c.id ? c.state : c.editPlayer(member.id),
                entry = state.entrust?.run,
                connection = this.teams.connectionKey(member.id)
            ensure(
                this.teams.isOnline(member.id) &&
                    key(connection) &&
                    digest(connection) === sharedConnectionHash(member),
                'Shared entry participant connection changed',
                ErrorCode.TeamTargetChanged,
            )
            ensure(
                state.world.map_id === run.map_id &&
                    entry?.map_id === run.map_id &&
                    entry.entrust_id === definition.configId &&
                    entry.dungeon_id === definition.dungeonId &&
                    entry.kind === definition.kind &&
                    entry.status === 2 &&
                    !entry.battle_complete &&
                    !state.sharedTeamRun &&
                    !state.multiCampaign &&
                    !state.storyCampaign &&
                    !state.cultTrial &&
                    !state.abyssRun,
                'Shared participant entry is unavailable or changed',
                ErrorCode.TeamTargetChanged,
            )
            ensure(positive(entry.instance_id), 'Shared entry instance identity is malformed', ErrorCode.GameConfig)
            requireFreshSharedEntry(state, blueprint)
            states.set(member.id, state)
        }
        // Only identity is shared here. Do not copy another player's combat,
        // reward receipts, assets, entry return position or completion flags.
        for (const member of run.members) {
            const state = states.get(member.id)
            state.sharedTeamRun = {
                id: run.id,
                generation: run.generation,
                lease: member.lease,
                entry_instance_id: state.entrust.run.instance_id,
            }
        }
        return {
            run: this.#save(run, {
                ...run,
                phase: 'loading',
                player_agents: this.#allocatePlayerAgents(run),
                encounter: newSharedEncounter(blueprint, c.now),
            }),
            room,
            states,
        }
    }
    close(c) {
        const { run } = this.requireCurrent(c)
        ensure(c.id === run.captain, 'Only the captain may close a shared run', ErrorCode.IsNotMatchTeamLeader)
        if (run.phase === 'closed') return run
        // This revokes delivery authority only. The entry/exit adapter remains
        // responsible for return worlds, member departure and personal claims.
        const encounter = structuredClone(run.encounter)
        if (encounter) delete encounter.pending_control
        return this.#save(run, { ...run, phase: 'closed', ...(encounter ? { encounter } : {}) })
    }
    repeatSceneExit(c) {
        const receipt = c.state.lastSharedSceneExit
        if (!receipt) return false
        const run = this.read(receipt.id),
            departure = run?.departures?.[c.id]
        ensure(
            receipt.version === 1 &&
                run &&
                receipt.generation === run.generation &&
                departure &&
                receipt.entry_instance_id === departure.entry_instance_id,
            'Shared exit receipt is detached from its run',
            ErrorCode.GameConfig,
        )
        return true // A repeat does not teleport again or grant rewards.
    }
    exitScene(c, exitPersonal, { membershipAuthority, handoff = true } = {}) {
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared exit requires an atomic participant transaction',
            ErrorCode.GameConfig,
        )
        const { room, run } = membershipAuthority
                ? this.#membershipExitAuthority(c, membershipAuthority)
                : this.requireScene(c),
            selected = currentMapFormation(c.state),
            owned = new Set(selected.heroes.map((hero) => String(hero.guid))),
            entryId = c.state.entrust.run.instance_id,
            encounter = structuredClone(run.encounter ?? {}),
            outgoing = [],
            stamp = BigInt(c.now) * 1000n
        for (const slot of selected.slots ?? []) {
            const pet = currentMapPet(c.state, slot)
            if (pet) owned.add(String(pet.guid))
        }
        const retired = new Set(owned),
            deletes = []
        let bulletStamp = stamp
        for (const [id, bullet] of Object.entries(encounter.bullets ?? {})) {
            if (bullet.owner_id !== c.id || bullet.removed) continue
            bullet.removed = true
            delete bullet.info
            delete bullet.reported_attributes
            delete bullet.attributes_updated_at
            retired.add(id)
            deletes.push({ unit_id: bullet.unit_id, bullet_id: id, action_type: 3 })
            const last = BigInt(bullet.action_time ?? bullet.create_op_time)
            if (last > bulletStamp) bulletStamp = last
        }
        if (deletes.length)
            outgoing.push(['CSProtoBulletActionChangeSync', { action_info: deletes, op_time: String(bulletStamp) }])
        for (const [id, summon] of Object.entries(encounter.summons ?? {})) {
            if (summon.owner_id !== c.id || summon.removed) continue
            summon.removed = true
            summon.removed_at = c.now
            delete summon.info
            delete summon.reported_attributes
            retired.add(id)
            outgoing.push(['SCProtoObjDisappearNtf', { agent_uid: id, is_client_create: summon.summon_type === 3 }])
        }
        // Effects on remaining executors may outlive the caster. Keep their
        // existing lifetime;only a removed executor loses its runtime cache.
        encounter.elements = Object.fromEntries(
            Object.entries(encounter.elements ?? {}).filter(([, row]) => !retired.has(row.tar_id)),
        )
        for (const id of retired) {
            delete encounter.skill_sync?.[id]
            delete encounter.owned_properties?.[id]
        }
        const departures = {
                ...run.departures,
                [c.id]: {
                    reason: 'quit',
                    at: c.now,
                    entry_instance_id: entryId,
                    connection_hash: run.members.find((member) => member.id === c.id).admission_connection_hash,
                    actor_ids: [...owned],
                },
            },
            pending = { ...run, departures },
            remaining = activeSharedMembers(pending),
            controller =
                handoff &&
                remaining.find(
                    (member) =>
                        this.teams.isOnline(member.id) &&
                        digest(this.teams.connectionKey(member.id) ?? '') === sharedConnectionHash(member),
                ),
            oldControl = encounter.control
        if (oldControl?.player_id === c.id) {
            const root = ((3n << 56n) | BigInt(oldControl.object_id)).toString()
            c.pushBefore('SCProtoControlChangeByDelNtf', { agent_uid: root })
            encounter.control = null
            if (controller) {
                ensure(
                    positive((encounter.control_epoch ?? 0) + 1),
                    'Shared control epoch exhausted',
                    ErrorCode.GameConfig,
                )
                encounter.control_epoch++
                encounter.control = {
                    ...oldControl,
                    player_id: controller.id,
                    lease: controller.lease,
                    connection_hash: sharedConnectionHash(controller),
                    epoch: encounter.control_epoch,
                    granted_at: c.now,
                }
                encounter.control_history = {
                    ...encounter.control_history,
                    [oldControl.object_id]: { ...encounter.control },
                }
                const compiled = compileSharedTeamTarget(this.teams.tables, room),
                    blueprint = sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length)
                // Skill replay state belongs to the previous execution owner.
                // The same NPCs/HP remain;only their control epoch changes.
                for (const id of blueprint.groups[oldControl.object_id].ids) delete encounter.skill_sync?.[id]
            }
        }
        const states = c.sharedTeamStates ?? new Map()
        states.set(c.id, c.state)
        for (const member of activeSharedMembers(run)) {
            const state =
                    member.id === c.id
                        ? c.state
                        : (states.get(member.id) ?? this.store.read(member.id, (value) => structuredClone(value))),
                notify = (name, value) => c.pushTo(member.id, name, value)
            const changed = clearBattleActorRelations(
                { ...c, id: member.id, state, pushBefore: notify },
                [...retired],
                [String(c.id)],
            )
            if (member.id !== c.id && changed) {
                const draft = c.editPlayer(member.id)
                draft.combat.hatred = state.combat.hatred
                states.set(member.id, draft)
            } else states.set(member.id, state)
        }
        if (!remaining.length) delete encounter.pending_control
        const saved = this.#save(run, {
                ...pending,
                phase: remaining.length ? run.phase : 'closed',
                ...(run.encounter ? { encounter } : {}),
            }),
            nextRoom = {
                ...room,
                members: room.members.map((member) => (member.id === c.id ? { ...member, play: false } : member)),
            }
        if (!remaining.length) {
            Object.assign(nextRoom, { state: 1, ready: [] })
            for (const key of ['run_id', 'play', 'pre_start_time', 'start_time']) delete nextRoom[key]
        }
        const onlineOverride = new Map(room.members.map((member) => [member.id, this.teams.isOnline(member.id)])),
            lobby = this.teams.commitRoom(c, nextRoom, 0, { states, onlineOverride })
        this.teams.publishMember(c, lobby, c.id, 5, { states, onlineOverride })
        if (!remaining.length) this.teams.publish(c, lobby, 21, { states, onlineOverride })
        for (const member of remaining) {
            for (const [name, value] of outgoing) c.pushTo(member.id, name, value)
            if (run.player_agents?.[c.id])
                c.pushTo(member.id, 'SCProtoObjDisappearNtf', { agent_uid: run.player_agents[c.id] })
        }
        const live = remaining.find(
            (member) =>
                this.teams.isOnline(member.id) &&
                digest(this.teams.connectionKey(member.id) ?? '') === sharedConnectionHash(member),
        )
        if (live) {
            const view = {
                    ...c,
                    id: live.id,
                    state: states.get(live.id),
                    combatSessionId: this.teams.connectionKey(live.id),
                    sharedTeamStates: states,
                },
                base = this.baseInfo(view, { states })
            for (const member of remaining) {
                c.pushTo(member.id, 'CSProtoMultiCampaignBaseInfoSync', base)
                for (const option of this.settlementSnapshots(view))
                    c.pushTo(member.id, 'CSProtoMultiCampaignSetTeamOptionSync', option)
            }
            if (oldControl?.player_id === c.id && encounter.control) {
                const root = ((3n << 56n) | BigInt(encounter.control.object_id)).toString()
                c.pushTo(encounter.control.player_id, 'CSProtoObjBattleInfoSync', this.encounterBattleInfo(view))
                c.pushTo(encounter.control.player_id, 'SCProtoControlChangeByAddNtf', {
                    agent_uid: root,
                    cli_data: { uuid: root },
                })
            }
        }
        c.state.lastSharedSceneExit = {
            version: 1,
            id: saved.id,
            generation: saved.generation,
            entry_instance_id: entryId,
        }
        delete c.state.sharedTeamRun
        return exitPersonal(c)
    }
    diagnoseRoute(id, ref, error) {
        const identity = `${id}:${ref?.id}:${error.code}:${error.message}`
        if (this.routeDiagnostics.has(identity)) return
        if (this.routeDiagnostics.size >= 64) this.routeDiagnostics.clear()
        this.routeDiagnostics.add(identity)
        console.warn(
            '[team-v2-run]',
            JSON.stringify({
                event: 'scene-route-rejected',
                player_id: id,
                run_id: ref?.id,
                error_code: error.code,
                reason: error.message,
            }),
        )
    }
    routeToken(id) {
        try {
            const row = this.routingVersion.get(id)
            if (!row?.run_id) return null
            const connection = this.teams.connectionKey(id)
            return JSON.stringify([
                row.id,
                row.revision,
                row.run_id,
                row.run_revision,
                row.phase,
                this.teams.isOnline(id),
                key(connection) ? digest(connection) : null,
            ])
        } catch (error) {
            this.diagnoseRoute(id, null, error)
            return 'invalid-shared-route'
        }
    }
    sceneRoute(state, id) {
        const ref = state.sharedTeamRun
        if (!ref) return null
        try {
            const { room, run, member } = this.requireCurrent({ id, combatSessionId: this.teams.connectionKey(id) })
            if (run.phase === 'closed' || room.state !== 4) return null
            const { definition } = compileSharedTeamTarget(this.teams.tables, room)
            this.#requireSceneBinding(state, run, member, definition)
            ensure(this.teams.isOnline(id), 'Shared participant is offline', ErrorCode.PlayerNotOnline)
            return Object.freeze({ map: run.map_id, scope: `team-v2:${run.id}:${run.generation}:${run.map_id}` })
        } catch (error) {
            this.diagnoseRoute(id, ref, error)
            return null
        }
    }
    #requireSceneBinding(state, run, member, definition) {
        const ref = state.sharedTeamRun,
            entry = state.entrust?.run
        ensure(
            ref &&
                typeof ref === 'object' &&
                !Array.isArray(ref) &&
                typeof ref.id === 'string' &&
                /^team-v2-run:[1-9]\d*$/.test(ref.id) &&
                positive(ref.generation) &&
                positive(ref.lease) &&
                positive(ref.entry_instance_id),
            'Saved shared scene reference is malformed',
            ErrorCode.GameConfig,
        )
        ensure(
            ref.id === run.id &&
                ref.generation === run.generation &&
                ref.lease === member.lease &&
                ref.entry_instance_id === entry?.instance_id &&
                ['loading', 'playing', 'complete', 'failed'].includes(run.phase) &&
                state.world.map_id === run.map_id &&
                entry?.map_id === run.map_id &&
                entry.entrust_id === definition.configId &&
                entry.dungeon_id === definition.dungeonId &&
                entry.kind === definition.kind &&
                [2, 3, 4].includes(entry.status) &&
                (entry.status !== 4 || run.phase === 'failed'),
            'Shared scene membership, entry or generation changed',
            ErrorCode.TeamTargetChanged,
        )
    }
    requireScene(c) {
        const { room, run } = this.requireCurrent(c)
        ensure(
            room.state === 4 &&
                ['loading', 'playing', 'complete', 'failed'].includes(run.phase) &&
                !run.departures?.[c.id],
            'Shared dungeon snapshot is not active',
            ErrorCode.TeamWaitStateSync,
        )
        const { definition } = compileSharedTeamTarget(this.teams.tables, room),
            member = run.members.find((value) => value.id === c.id)
        this.#requireSceneBinding(c.state, run, member, definition)
        return { room, run, definition }
    }
    #sceneMembers(c, states, project) {
        const { room, run, definition } = this.requireScene(c),
            values = []
        ensure(
            states === undefined || states instanceof Map,
            'Shared snapshot draft map is malformed',
            ErrorCode.GameConfig,
        )
        for (const member of activeSharedMembers(run)) {
            const build = (state) => {
                this.#requireSceneBinding(state, run, member, definition)
                return project(state, member)
            }
            const data =
                member.id === c.id
                    ? build(c.state)
                    : states?.has(member.id)
                      ? build(states.get(member.id))
                      : this.store.read(member.id, build)
            values.push(data)
        }
        return { room, run, definition, values }
    }
    baseInfo(c, { states } = {}) {
        const { run, definition, values } = this.#sceneMembers(c, states, (state, member) => ({
            player: currentMapMember(state, member.id),
            attr: currentMapMemberAttribute(this.teams.tables, state, member.id),
        }))
        // MCPS_READY preserves the existing campaign participation status.
        // It does not mark TeamV2Member.play or the future loading barrier done.
        return {
            dungeon_id: definition.dungeonId,
            dungeon_scene_id: run.map_id,
            player_list: values.map((value) => value.player),
            player_attr_list: values.map((value) => value.attr),
            team_option_list: activeSharedMembers(run)
                .filter((member) => run.settlement_options?.[member.id])
                .map((member) => ({ player_id: member.id, stay: run.settlement_options[member.id].stay })),
            player_status_list: activeSharedMembers(run).map((member) => ({ player_id: member.id, status: 1 })),
        }
    }
    worldActors(c, { states } = {}) {
        const { run, values: all } = this.#sceneMembers(c, states, (state, member) =>
                this.#visible(member)
                    ? {
                          player: currentWorldPlayer(this.teams.tables, state, member.id, c.now),
                          actors: currentWorldActorInfo(this.teams.tables, state),
                      }
                    : null,
            ),
            values = all.filter(Boolean)
        const heros = values.flatMap((value) => value.actors.attributes.heros)
        ensure(
            new Set(heros.map((value) => String(value.hero_guid))).size === heros.length,
            'Shared world actor identities overlap',
            ErrorCode.GameConfig,
        )
        return {
            // LOCAL wire-owner policy: use the actual captain consistently.
            // Neither this field nor WorldMapPlayer.host grants NPC control.
            creator_id: run.captain,
            players: values.map((value) => value.player),
            attributes: { heros },
            battle: { infos: values.flatMap((value) => value.actors.battle.infos) },
        }
    }
    playerAppearances(c, { states } = {}) {
        const { run, values } = this.#sceneMembers(c, states, (state, member) =>
            member.id === c.id || !this.#visible(member)
                ? null
                : {
                      id: member.id,
                      player: currentOtherPlayerInfo(this.teams.tables, state, member.id, c.now),
                  },
        )
        // Older internal v1 runs have no player_agents. Initialize only in
        // this explicit authenticated transaction,not as a read-side repair.
        const current = run.player_agents
            ? run
            : this.#save(run, { ...run, player_agents: this.#allocatePlayerAgents(run) })
        return values.filter(Boolean).map((value) => ({
            agent_uid: current.player_agents[value.id],
            agent_type: 1, // Current1.0 AgentType.Player;not FightObjType.Hero.
            player: value.player,
        }))
    }
    ensureEncounter(c, { states } = {}) {
        const { room, run } = this.requireScene(c)
        if (run.encounter) return run.encounter
        const compiled = compileSharedTeamTarget(this.teams.tables, room),
            blueprint = sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length)
        // Compatibility for an old internal run is an explicit authenticated
        // scene/load mutation. Never reset an already used private encounter.
        this.#sceneMembers(c, states, (state) => {
            requireFreshSharedEntry(state, blueprint)
            return null
        })
        return this.#save(run, { ...run, encounter: newSharedEncounter(blueprint, c.now) }).encounter
    }
    encounterObjects(c, records) {
        const { room, run } = this.requireScene(c)
        ensure(run.encounter, 'Shared encounter has not been initialized', ErrorCode.FunctionClosed)
        const blueprint = sharedEncounterBlueprint(
            this.teams.tables,
            compileSharedTeamTarget(this.teams.tables, room),
            run.members.length,
        )
        return sharedEncounterObjects(records, run.encounter, blueprint)
    }
    encounterBattleInfo(c) {
        const { run } = this.requireScene(c)
        ensure(run.encounter, 'Shared encounter has not been initialized', ErrorCode.FunctionClosed)
        return {
            infos: Object.values(run.encounter.entities).map((entity) => ({
                uuid: entity.uuid,
                hp: entity.hp,
                sp: entity.sp,
                alive_state: entity.alive_state,
                final_blow_guid: entity.final_blow_guid ?? '0',
                reason: 1,
            })),
        }
    }
    multiSnapshot(c, personalRun = c.state.entrust?.run) {
        const { run } = this.requireScene(c)
        ensure(run.encounter, 'Shared encounter has not been initialized', ErrorCode.FunctionClosed)
        return entrustMultiSnapshot(
            {
                ...personalRun,
                stage_index: run.encounter.stage_index,
                battle_start_time: run.encounter.battle_start_time ?? personalRun.battle_start_time,
            },
            run.members.length,
        )
    }
    validateStageInteraction(c, objectId) {
        const { room, run } = this.requireScene(c),
            compiled = compileSharedTeamTarget(this.teams.tables, room),
            blueprint = sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length),
            encounter = run.encounter,
            position = blueprint.stages.findIndex((stage) => stage.object_id === objectId),
            stage = blueprint.stages[position]
        ensure(run.phase !== 'failed', 'Shared challenge has already failed', ErrorCode.TeamWaitStateSync)
        ensure(encounter, 'Shared encounter has not been initialized', ErrorCode.FunctionClosed)
        if (stage?.type === 30) {
            this.requirePersonalVictory(c)
            return { room, run, compiled, blueprint, position, stage }
        }
        ensure(
            stage?.type === 13,
            'Shared enemy completion requires its canonical damage writer',
            ErrorCode.FunctionClosed,
        )
        const source = compiled.stages[position].row
        ensure(!source.statusReward, 'Shared marker reward source is not implemented', ErrorCode.FunctionClosed)
        ensure(stage.index <= encounter.stage_index, 'Shared challenge marker is not active', ErrorCode.TeamInBattle)
        if (stage.index < encounter.stage_index) return { room, run, compiled, blueprint, position, stage }
        ensure(
            this.proxyReportStatus(c).all_current,
            'Shared participants have not all reported their current scene proxy',
            ErrorCode.TeamWaitStateSync,
        )
        ensure(
            !materialStoryPlan(this.teams.tables, c.state.entrust.run),
            'Shared boss intro barrier is not implemented',
            ErrorCode.FunctionClosed,
        )
        const next = blueprint.stages[position + 1],
            group = blueprint.groups[next?.object_id]
        ensure(
            next?.type === 50 && group?.ids.length,
            'Shared marker has no configured next enemy wave',
            ErrorCode.GameConfig,
        )
        ensure(
            group.ids.every((id) => encounter.entities[id].hp === encounter.entities[id].max_hp),
            'Shared marker would restart an already damaged or defeated wave',
            ErrorCode.TeamInBattle,
        )
        return { room, run, compiled, blueprint, position, stage }
    }
    completeStageMarker(c, objectId) {
        const { run, blueprint, position, stage } = this.validateStageInteraction(c, objectId)
        if (stage.index < run.encounter.stage_index) return false
        ensure(uint(c.now) && c.now > 0, 'Shared stage clock is malformed', ErrorCode.GameConfig)
        // LOCAL controller selection: one admitted captain owns the static
        // NPC group. A member clicking the marker does not become its owner.
        const controller =
                activeSharedMembers(run).find((member) => member.id === run.captain) ?? activeSharedMembers(run)[0],
            next = blueprint.stages[position + 1],
            epoch = (run.encounter.control_epoch ?? 0) + 1
        ensure(positive(epoch), 'Shared control epoch exhausted', ErrorCode.GameConfig)
        const encounter = {
            ...run.encounter,
            stage_index: next.index,
            battle_start_time: run.encounter.battle_start_time ?? c.now,
            control_epoch: epoch,
            control: {
                object_id: next.object_id,
                player_id: controller.id,
                generation: run.generation,
                lease: controller.lease,
                connection_hash: sharedConnectionHash(controller),
                epoch,
                granted_at: c.now,
            },
        }
        encounter.control_history = {
            ...encounter.control_history,
            [encounter.control.object_id]: { ...encounter.control },
        }
        this.#save(run, { ...run, phase: 'playing', encounter })
        this.#publishStage(c, run, encounter, blueprint)
        return true
    }
    #publishStage(c, run, encounter, blueprint, previousControl = null, states) {
        const { values } = this.#sceneMembers(c, states, (state, member) => ({
            member,
            entry: state.entrust.run,
            material:
                state.entrust.run.battle_complete && state.entrust.run.kind === 'material'
                    ? materialDungeonSnapshot(state)
                    : null,
            boxes: state.entrust.run.battle_complete ? entrustChestSnapshot(this.teams.tables, state) : null,
        }))
        for (const { member, entry, material, boxes } of values) {
            if (previousControl) {
                const agent_uid = ((3n << 56n) | BigInt(previousControl.object_id)).toString()
                if (member.id === previousControl.player_id)
                    c.pushTo(member.id, 'SCProtoControlChangeByDelNtf', { agent_uid })
                c.pushTo(member.id, 'SCProtoObjDisappearNtf', { agent_uid })
            }
            const multi = this.multiSnapshot(c, entry)
            if (material) c.pushTo(member.id, 'SCProtoDungeonMaterialInfoSync', material)
            if (boxes) c.pushTo(member.id, 'CSProtoStaminaBoxSync', boxes)
            c.pushTo(member.id, 'CSProtoMultiCampaignInfoSync', { camp: [multi] })
            c.pushTo(member.id, 'CSProtoCurMultiCampaignInfoSync', multi)
            c.pushTo(member.id, 'CSProtoObjBattleInfoSync', this.encounterBattleInfo(c))
            c.pushTo(member.id, 'CSProtoWorldMapSync', {
                cmd: 47,
                creator_id: run.captain,
                map_id: run.map_id,
                map_info: {
                    creator_id: run.captain,
                    map_id: run.map_id,
                    objs: sharedEncounterObjects(entry.scene_objects, encounter, blueprint),
                },
            })
            this.#publishPersonalChest(c, member.id, boxes, blueprint)
            this.#publishControl(c, member.id, encounter, blueprint)
        }
    }
    #combatActors(c, blueprint) {
        const actors = new Map()
        const { run } = this.#sceneMembers(c, undefined, (state, member) => {
            const { heroes, slots } = currentMapFormation(state),
                add = (guid, kind) => {
                    ensure(
                        !actors.has(guid) && !Object.hasOwn(blueprint.entities, guid),
                        'Shared actor identity is duplicated',
                        ErrorCode.GameConfig,
                    )
                    actors.set(guid, { id: member.id, kind })
                }
            for (const hero of heroes) add(String(hero.guid), 'hero')
            for (const slot of slots ?? []) {
                const pet = currentMapPet(state, slot)
                if (!pet) continue
                ensure(
                    String(pet.hero_id) === String(slot.hero_id),
                    'Shared pet binding is malformed',
                    ErrorCode.GameConfig,
                )
                add(String(pet.guid), 'pet')
            }
            return null
        })
        for (const [guid, summon] of Object.entries(run.encounter?.summons ?? {})) {
            ensure(
                !actors.has(guid) && !Object.hasOwn(blueprint.entities, guid),
                'Shared summon identity overlaps a scene actor',
                ErrorCode.GameConfig,
            )
            actors.set(guid, {
                id: summon.owner_id,
                kind: 'summon',
                personal: summon.personal,
                removed: !!summon.removed || summon.vitals?.alive_state === 1,
            })
        }
        for (const [owner, departure] of Object.entries(run.departures ?? {}))
            for (const guid of departure.actor_ids) {
                ensure(
                    !actors.has(guid) && !Object.hasOwn(blueprint.entities, guid),
                    'Departed actor overlaps the active roster',
                    ErrorCode.GameConfig,
                )
                actors.set(guid, {
                    id: Number(owner),
                    kind: 'retired',
                    personal: true,
                    removed: true,
                    historical: true,
                })
            }
        return actors
    }
    relationActors(c) {
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            )
        return new Set([
            ...[...this.#combatActors(c, blueprint)].filter(([, actor]) => !actor.removed).map(([id]) => id),
            ...Object.keys(blueprint.entities),
            ...activeSharedMembers(run).map((member) => String(member.id)),
        ])
    }
    #skillAuthority(c, value) {
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
            id = u64(value),
            actor = this.#combatActors(c, blueprint).get(id)
        ensure(run.encounter, 'Shared skill encounter is not initialized', ErrorCode.TeamWaitStateSync)
        if (run.phase === 'failed') return { inactive: true }
        if (actor) {
            if (actor.removed) return { inactive: true }
            ensure(actor.id === c.id, 'Shared skill actor is controlled by another player', ErrorCode.InvalidTarget)
            return {
                run,
                blueprint,
                id,
                personal: actor.personal ?? true,
                directPersonal: actor.kind === 'hero' || actor.kind === 'pet',
            }
        }
        const definition = blueprint.entities[id],
            enemy = run.encounter?.entities[id]
        ensure(definition && enemy, 'Shared skill actor is not in this encounter', ErrorCode.InvalidTarget)
        if (enemy.hp === 0) return { inactive: true }
        const control = run.encounter.control
        ensure(
            run.phase === 'playing' &&
                blueprint.groups[definition.object_id].stage_index === run.encounter.stage_index &&
                control?.object_id === definition.object_id,
            'Shared skill actor is not in the active wave',
            ErrorCode.TeamWaitStateSync,
        )
        ensure(
            control.player_id === c.id &&
                this.teams.isOnline(c.id) &&
                control.connection_hash === digest(this.teams.connectionKey(c.id) ?? ''),
            'Shared skill reporter is not the current NPC controller',
            ErrorCode.InvalidTarget,
        )
        return { run, blueprint, id, personal: false, directPersonal: false }
    }
    requireSkillCaster(c, value) {
        return !this.#skillAuthority(c, value).inactive
    }
    syncSkill(c, request, kind, localHandler) {
        ensure(
            this.db.inTransaction,
            'Shared skill synchronization requires an atomic transaction',
            ErrorCode.GameConfig,
        )
        if (u64(request.unit_id) === '0') {
            if (this.requireScene(c).run.phase === 'failed') return
            // Item/passive selfId0 has no remote physical actor. Preserve its
            // existing configured local contract,not a fabricated main hero.
            return localHandler(c, request)
        }
        const authority = this.#skillAuthority(c, request.unit_id)
        if (authority.inactive) return
        const { run, blueprint, id, directPersonal } = authority,
            program = sharedSkillProgram(this.teams.tables, kind, request)
        if (BigInt(u64(request.op_time)) < BigInt(run.encounter.created_at) * 1000n) return
        const result = reduceSharedSkillSync(run.encounter.skill_sync?.[id], c.id, kind, request, program)
        if (!result) return
        if (directPersonal)
            localHandler(
                {
                    ...c,
                    push: (name, value) => {
                        c.push(name, value)
                        if (name === 'CSProtoObjBattleInfoSync')
                            for (const member of activeSharedMembers(run))
                                if (member.id !== c.id) c.pushTo(member.id, name, value)
                    },
                },
                request,
            )
        const encounter = {
            ...run.encounter,
            skill_sync: { ...run.encounter.skill_sync, [id]: result.next },
        }
        validateSharedEncounter({ ...run, encounter }, blueprint)
        this.#save(run, { ...run, encounter })
        for (const member of activeSharedMembers(run))
            if (member.id !== c.id)
                c.pushTo(member.id, kind === 'start' ? 'SCProtoSkillStartSync' : 'CSProtoSkillStopSync', result.payload)
    }
    #spawnCreator(c, value) {
        const current = this.requireScene(c),
            idValue = u64(value),
            created = current.run.encounter?.summons?.[idValue] ?? current.run.encounter?.bullets?.[idValue]
        if (created) {
            ensure(
                created.owner_id === c.id &&
                    knownSharedConnection(
                        current.run.members.find((member) => member.id === c.id),
                        created.connection_hash,
                    ),
                'Nested creation is not from the recorded controller',
                ErrorCode.InvalidTarget,
            )
            return { ...current, id: idValue, personal: created.personal, directPersonal: false }
        }
        const authority = this.#skillAuthority(c, value)
        if (!authority.inactive) return authority
        // SendCreate flushes pending HP first. A real granted NPC may already
        // be dead,even in the previous wave,when its bullet create arrives.
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
            id = u64(value),
            definition = blueprint.entities[id],
            control =
                run.encounter.control_history?.[definition.object_id] ??
                (run.encounter.control?.object_id === definition.object_id ? run.encounter.control : null)
        if (!control) return { inactive: true } // Do not invent grants for an old unproven wave.
        ensure(
            control.player_id === c.id &&
                knownSharedConnection(
                    run.members.find((member) => member.id === c.id),
                    control.connection_hash,
                ),
            'Late bullet creation is not from its historical NPC controller',
            ErrorCode.InvalidTarget,
        )
        return { run, blueprint, id, personal: false, directPersonal: false }
    }
    #mutateBullets(c, mutate) {
        ensure(this.db.inTransaction, 'Shared bullets require an atomic transaction', ErrorCode.GameConfig)
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            )
        ensure(run.encounter, 'Shared bullet encounter is not initialized', ErrorCode.TeamWaitStateSync)
        const encounter = structuredClone(run.encounter),
            frames = []
        let reservedActors
        const result = mutate({
            run,
            encounter,
            blueprint,
            teams: this.teams,
            store: this.store,
            creator: (caller, value) => this.#skillAuthority(caller, value),
            bulletCreator: (caller, value) => this.#spawnCreator(caller, value),
            spawnCreator: (caller, value) => this.#spawnCreator(caller, value),
            reservedActor: (value) => {
                reservedActors ??= this.#combatActors(c, blueprint)
                return reservedActors.has(value) || Object.hasOwn(blueprint.entities, value)
            },
            emit: (recipient, name, value) => {
                if (activeSharedMembers(run).some((member) => member.id === recipient))
                    frames.push({ recipient, name, value })
            },
        })
        validateSharedEncounter({ ...run, encounter }, blueprint)
        if (!same(encounter, run.encounter)) this.#save(run, { ...run, encounter })
        for (const frame of frames) c.pushTo(frame.recipient, frame.name, frame.value)
        return result
    }
    createBullets(c, request, local) {
        return this.#mutateBullets(c, (ctx) => {
            if (ctx.run.phase !== 'failed') createSharedBullets(ctx, c, request, local)
        })
    }
    changeBullets(c, request) {
        return this.#mutateBullets(c, (ctx) =>
            changeSharedBullets(
                ctx,
                c,
                ctx.run.phase === 'failed'
                    ? { ...request, action_info: (request.action_info ?? []).filter((row) => row.action_type === 3) }
                    : request,
            ),
        )
    }
    reboundBullet(c, request, confirmation = false) {
        return this.#mutateBullets(c, (ctx) =>
            (confirmation ? confirmSharedRebound : requestSharedRebound)(ctx, c, request),
        )
    }
    createSummon(c, request) {
        return this.#mutateBullets(c, (ctx) => {
            if (ctx.run.phase === 'failed')
                ctx.emit(c.id, 'SCProtoCreateSummon', {
                    unit_id: '0',
                    battle_index: u64(request.verify_info?.battle_index),
                })
            else createSharedSummon(ctx, c, request)
        })
    }
    removeSummon(c, request) {
        const id = this.#mutateBullets(c, (ctx) => removeSharedSummon(ctx, c, request))
        if (id) this.#finishSharedRelations(c, this.requireScene(c).run, { ids: [id] })
    }
    replaySummons(c) {
        const { run } = this.requireScene(c)
        for (const summon of Object.values(run.encounter?.summons ?? {})) {
            if (summon.removed || summon.vitals?.alive_state === 1) continue
            const value = sharedSummonAppearance(summon, c.now)
            if (summon.owner_id === c.id) c.push('SCProtoNormalWorldBatchObjAppearSync', { obj: [value] })
            else c.push('SCProtoObjAppearNtf', value)
        }
    }
    elementQuery(c, ids) {
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
            actors = this.#combatActors(c, blueprint),
            selected = new Set(ids.map(u64))
        for (const id of selected)
            ensure(
                id !== '0' && (actors.has(id) || Object.hasOwn(blueprint.entities, id)),
                'Element target is not in the current shared encounter',
            )
        const own = new Set([...selected].filter((id) => actors.get(id)?.id === c.id)),
            remote = []
        this.#sceneMembers(c, undefined, (state, member) => {
            if (member.id === c.id) return null
            const targets = new Set([...selected].filter((id) => actors.get(id)?.id === member.id))
            if (!targets.size) return null
            ensure(
                state.combat?.map_id === run.map_id,
                'Shared element owner is not in the current battle',
                ErrorCode.GameConfig,
            )
            for (const row of Object.values(state.combat.elements ?? {}))
                if (targets.has(row.tar_id)) remote.push(structuredClone(row))
            return null
        })
        for (const row of Object.values(run.encounter?.elements ?? {})) {
            const enemy = blueprint.entities[row.tar_id]
            if (
                selected.has(row.tar_id) &&
                enemy &&
                run.encounter.entities[row.tar_id].hp > 0 &&
                blueprint.groups[enemy.object_id].stage_index === run.encounter.stage_index
            )
                remote.push(structuredClone(row))
        }
        // Querying a remote entity must not reexecute its local damage/grade
        // roots. Current10706 op1 restores remote presentation with original
        // timing/layers;op10 is reserved for the target's execution owner.
        return { own, remote: remote.map((row) => ({ ...row, op: 1 })) }
    }
    inactiveEnemyGroup(c, id) {
        if (BigInt(id) >> 56n === 17n) {
            const summon = this.requireScene(c).run.encounter?.summons?.[id]
            ensure(summon, 'Relation summon is not in this shared encounter', ErrorCode.InvalidTarget)
            return summon.removed || summon.vitals?.alive_state === 1 ? { root: id, members: [id] } : null
        }
        if (BigInt(id) >> 56n !== 3n) return null
        const { room, run } = this.requireScene(c),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
            definition = blueprint.entities[id]
        ensure(definition, 'Battle relation enemy is not in the current shared encounter')
        const group = blueprint.groups[definition.object_id]
        return group.stage_index !== run.encounter.stage_index ||
            group.ids.every((id) => run.encounter.entities[id].hp === 0)
            ? { root: group.ids[0], members: group.ids }
            : null
    }
    #finishSharedRelations(c, run, group) {
        const ids = new Set(group.ids),
            hasRelations = (state) => {
                const graph = state.combat?.hatred
                if (!graph) return false
                ensure(
                    graph.objects &&
                        graph.players &&
                        typeof graph.objects === 'object' &&
                        typeof graph.players === 'object',
                    'Shared participant battle relations are malformed',
                    ErrorCode.GameConfig,
                )
                return Object.values(graph).some((entries) =>
                    Object.entries(entries).some(([id, value]) => {
                        ensure(
                            Array.isArray(value.target_obj_ids) && Array.isArray(value.player_obj_ids),
                            'Shared participant battle relation edges are malformed',
                            ErrorCode.GameConfig,
                        )
                        return ids.has(id) || value.target_obj_ids.some((target) => ids.has(target))
                    }),
                )
            }
        for (const member of activeSharedMembers(run)) {
            const affected = member.id === c.id ? hasRelations(c.state) : this.store.read(member.id, hasRelations)
            if (affected) {
                ensure(
                    typeof c.editPlayer === 'function',
                    'Shared relation cleanup requires an atomic participant draft',
                    ErrorCode.GameConfig,
                )
                finishEnemyGroupRelations(
                    {
                        ...c,
                        id: member.id,
                        state: member.id === c.id ? c.state : c.editPlayer(member.id),
                        push: (name, value) => c.pushTo(member.id, name, value),
                    },
                    group.ids[0],
                    { root: group.ids[0], members: group.ids },
                )
            } else c.pushTo(member.id, 'CSProtoHatredResetSync', { is_player: false, obj_id: group.ids[0] })
        }
    }
    damageSnapshot(c) {
        const { run } = this.requireScene(c)
        return {
            info: run.members.map((member) => ({
                player_id: member.id,
                sum_dmg: run.encounter?.damage_by_player?.[member.id] ?? '0',
            })),
        }
    }
    #settlePersonalVictories(c, sharedRun, fresh) {
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared victory requires atomic participant drafts',
            ErrorCode.GameConfig,
        )
        const states = new Map([[c.id, c.state]]),
            definition = compileSharedTeamTarget(this.teams.tables, {
                typ: sharedRun.typ,
                target: sharedRun.target,
            }).definition
        for (const member of activeSharedMembers(sharedRun)) {
            const alreadyWon = (state) => {
                this.#requireSceneBinding(state, sharedRun, member, definition)
                if (!state.entrust.run.battle_complete) return false
                this.#validatePersonalVictory(state, sharedRun)
                return true
            }
            if (member.id === c.id ? alreadyWon(c.state) : this.store.read(member.id, alreadyWon)) continue
            const state = member.id === c.id ? c.state : c.editPlayer(member.id),
                own = state.entrust.run,
                encounter = sharedRun.encounter
            own.battle_start_time = encounter.battle_start_time
            own.real_start_time = encounter.battle_start_time
            own.end_time = encounter.combat_end_time
            own.stage_index = encounter.stage_index
            own.damage_total = encounter.damage_by_player?.[member.id] ?? '0'
            ensure(
                settleEntrustVictory(this.teams.tables, state, c.now, {
                    sharedVictory: sharedRun,
                    freshMaterialVictory: fresh && own.kind === 'material',
                    freshActiveDungeonVictory: fresh && own.kind === 'weekly',
                }),
                'Canonical shared victory did not settle its participant',
                ErrorCode.GameConfig,
            )
            own.shared_victory = {
                id: sharedRun.id,
                generation: sharedRun.generation,
                entry_instance_id: own.instance_id,
                end_time: encounter.combat_end_time,
                star_mask: own.star_mask,
                squad_disabled_count: own.squad_disabled_count,
            }
            refreshSharedEntrustChest(this.teams.tables, state)
            states.set(member.id, state)
        }
        return states
    }
    #validatePersonalVictory(state, run) {
        const own = state.entrust?.run,
            receipt = own?.shared_victory
        ensure(
            own?.battle_complete === true &&
                own.status === 3 &&
                receipt &&
                receipt.id === run.id &&
                receipt.generation === run.generation &&
                receipt.entry_instance_id === own.instance_id &&
                receipt.end_time === run.encounter.combat_end_time &&
                receipt.star_mask === own.star_mask &&
                receipt.squad_disabled_count === own.squad_disabled_count &&
                own.end_time === receipt.end_time &&
                own.battle_start_time === run.encounter.battle_start_time,
            'Shared personal victory receipt is malformed or detached',
            ErrorCode.GameConfig,
        )
    }
    requirePersonalVictory(c) {
        const { run } = this.requireScene(c)
        ensure(run.phase === 'complete' && run.encounter?.combat_end_time, 'Shared dungeon enemies are not defeated')
        this.#validatePersonalVictory(c.state, run)
        return run
    }
    timeoutFailure(c, { required = false } = {}) {
        const { room, run } = this.requireScene(c)
        return this.#timeoutFailure(c, room, run, required)
    }
    #timeoutFailure(c, room, run, required) {
        if (run.phase === 'failed') return true
        if (run.phase === 'complete') return false // A late failure cannot revoke an accepted win.
        if (run.phase !== 'playing' || !run.encounter?.battle_start_time) {
            ensure(!required, 'Shared battle has not started', ErrorCode.TeamWaitStateSync)
            return false
        }
        const compiled = compileSharedTeamTarget(this.teams.tables, room),
            proof = currentTimeoutFailure(
                this.teams.tables,
                compiled.route.dungeon,
                run.encounter.battle_start_time,
                c.now,
                { diagnostics: required },
            )
        if (proof.met !== true) {
            ensure(
                !required,
                'Shared failure has no current satisfied timeout proof',
                proof.met === null ? ErrorCode.FunctionClosed : ErrorCode.TeamWaitStateSync,
            )
            return false
        }
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared failure requires an atomic participant transaction',
            ErrorCode.GameConfig,
        )
        const blueprint = sharedEncounterBlueprint(this.teams.tables, compiled, run.members.length),
            states = new Map(),
            actors = new Set([
                ...Object.keys(blueprint.entities),
                ...Object.keys(run.encounter.summons ?? {}),
                ...Object.keys(run.encounter.bullets ?? {}),
                ...Object.values(run.departures ?? {}).flatMap((row) => row.actor_ids),
            ]),
            failure = {
                version: 1,
                reason: 'timeout',
                result: 4,
                started_at: run.encounter.battle_start_time,
                at: c.now,
                expression: proof.expression,
            },
            previousControl = run.encounter.control,
            encounter = structuredClone(run.encounter)
        encounter.control = null
        delete encounter.pending_control
        encounter.failed_at = c.now
        for (const skill of Object.values(encounter.skill_sync ?? {})) delete skill.active
        const saved = this.#save(run, { ...run, phase: 'failed', failure, encounter })
        for (const member of activeSharedMembers(saved)) {
            const state = member.id === c.id ? c.state : c.editPlayer(member.id)
            this.#requireSceneBinding(state, saved, member, compiled.definition)
            const selected = currentMapFormation(state)
            for (const hero of selected.heroes) actors.add(String(hero.guid))
            for (const slot of selected.slots ?? []) {
                const pet = currentMapPet(state, slot)
                if (pet) actors.add(String(pet.guid))
            }
            ensure(
                !state.entrust.run.battle_complete,
                'Failure cannot overwrite a personal victory',
                ErrorCode.GameConfig,
            )
            Object.assign(state.entrust.run, {
                status: 4,
                end_time: failure.at,
                shared_failure: {
                    id: saved.id,
                    generation: saved.generation,
                    entry_instance_id: state.entrust.run.instance_id,
                    at: failure.at,
                },
            })
            states.set(member.id, state)
        }
        for (const member of activeSharedMembers(saved)) {
            const state = states.get(member.id),
                emit = (name, value) => this.teams.notify(c, member.id, name, value)
            clearBattleActorRelations(
                { ...c, id: member.id, state, pushBefore: emit },
                [...actors],
                run.members.map((row) => String(row.id)),
            )
        }
        c.sharedTeamStates = states
        if (previousControl)
            this.teams.notify(c, previousControl.player_id, 'SCProtoControlChangeByDelNtf', {
                agent_uid: ((3n << 56n) | BigInt(previousControl.object_id)).toString(),
            })
        for (const member of activeSharedMembers(saved)) {
            if (
                !this.teams.isOnline(member.id) ||
                digest(this.teams.connectionKey(member.id) ?? '') !== sharedConnectionHash(member)
            )
                continue
            const emit = (name, value) => this.teams.notify(c, member.id, name, value)
            syncEntrust(
                {
                    ...c,
                    id: member.id,
                    state: states.get(member.id),
                    combatSessionId: this.teams.connectionKey(member.id),
                    sharedTeamStates: states,
                    pushBefore: emit,
                    push: emit,
                },
                states.get(member.id).entrust.run,
            )
        }
        return true
    }
    recoverPersonalVictory(c) {
        const { room, run } = this.requireScene(c)
        if (run.phase !== 'complete') return false
        if (c.state.entrust.run.battle_complete) {
            this.#validatePersonalVictory(c.state, run)
            return false
        }
        // A prior completed internal run has a real terminal witness,but no
        // fresh period witness or historical formation-life snapshot to invent.
        const states = this.#settlePersonalVictories(c, run, false),
            blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            )
        this.#publishStage(c, run, run.encounter, blueprint, null, states)
        return true
    }
    publishPersonalScene(c) {
        const { room, run } = this.requireScene(c)
        const blueprint = sharedEncounterBlueprint(
            this.teams.tables,
            compileSharedTeamTarget(this.teams.tables, room),
            run.members.length,
        )
        c.push('CSProtoWorldMapSync', {
            cmd: 47,
            creator_id: run.captain,
            map_id: run.map_id,
            map_info: {
                creator_id: run.captain,
                map_id: run.map_id,
                objs: sharedEncounterObjects(c.state.entrust.run.scene_objects, run.encounter, blueprint),
            },
        })
    }
    #publishPersonalChest(c, recipient, boxes, blueprint) {
        if (!boxes?.boxes.some((box) => box.finish_time > 0)) return
        const last = blueprint.stages.at(-1)
        ensure(last.type === 30, 'Shared stamina chest stage is unavailable', ErrorCode.GameConfig)
        c.pushTo(recipient, 'SCProtoObjAppearNtf', {
            agent_uid: ((8n << 56n) | BigInt(last.object_id)).toString(),
            agent_type: 9,
            obj: { obj_id: last.object_id, obj_type: 0 },
        })
    }
    replayPersonalChest(c) {
        const { room, run } = this.requireScene(c)
        if (!c.state.entrust.run.battle_complete) return
        this.#validatePersonalVictory(c.state, run)
        this.#publishPersonalChest(
            c,
            c.id,
            entrustChestSnapshot(this.teams.tables, c.state),
            sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
        )
    }
    reduceBattle(c, request, reduce) {
        const { room, run } = this.requireScene(c)
        ensure(this.db.inTransaction, 'Shared battle requires an atomic transaction', ErrorCode.GameConfig)
        if (run.phase === 'failed' || this.timeoutFailure(c)) return
        ensure(
            ['loading', 'playing', 'complete'].includes(run.phase) && run.encounter,
            'Shared combat has not been started by its challenge marker',
            ErrorCode.TeamWaitStateSync,
        )
        const control = run.encounter.control
        if (control)
            ensure(
                this.teams.isOnline(control.player_id) &&
                    digest(this.teams.connectionKey(control.player_id) ?? '') === control.connection_hash,
                'Shared NPC controller connection changed',
                ErrorCode.TeamTargetChanged,
            )
        const blueprint = sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
            actors = this.#combatActors(c, blueprint)
        const result = reduceSharedCombatReport(c, request, {
                run,
                blueprint,
                actors,
                reduce,
                controllerIsCurrent: (id) =>
                    this.teams.isOnline(id) &&
                    digest(this.teams.connectionKey(id) ?? '') ===
                        sharedConnectionHash(run.members.find((member) => member.id === id)),
            }),
            encounter = result.encounter,
            previousControl = encounter.control,
            group = blueprint.groups[previousControl?.object_id]
        if (previousControl)
            encounter.control_history = {
                ...encounter.control_history,
                [previousControl.object_id]: { ...previousControl },
            }
        for (const id of [...result.dead, ...result.spawnedDead])
            if (encounter.skill_sync?.[id]?.active) {
                const { active, ...receipt } = encounter.skill_sync[id]
                encounter.skill_sync[id] = receipt
            }
        let advanced = false,
            phase = run.phase
        if (
            group &&
            group.ids.some((id) => result.dead.has(id)) &&
            group.ids.every((id) => encounter.entities[id].hp === 0)
        ) {
            const position = blueprint.stages.findIndex((stage) => stage.index === encounter.stage_index),
                next = blueprint.stages[position + 1]
            ensure(
                next && [13, 30, 50].includes(next.type),
                'Shared wave has no configured continuation',
                ErrorCode.GameConfig,
            )
            encounter.stage_index = next.index
            encounter.control = null
            if (next.type === 50) {
                const nextGroup = blueprint.groups[next.object_id]
                ensure(
                    nextGroup?.ids.every((id) => encounter.entities[id].hp === encounter.entities[id].max_hp),
                    'Shared next wave is not a fresh canonical roster',
                    ErrorCode.GameConfig,
                )
                ensure(positive(encounter.control_epoch + 1), 'Shared control epoch exhausted', ErrorCode.GameConfig)
                encounter.control_epoch++
                encounter.control = {
                    ...previousControl,
                    object_id: next.object_id,
                    epoch: encounter.control_epoch,
                    granted_at: c.now,
                }
                encounter.control_history[next.object_id] = { ...encounter.control }
            } else if (next.type === 30) {
                phase = 'complete'
                encounter.combat_end_time = c.now
            }
            advanced = true
        }
        validateSharedEncounter({ ...run, encounter }, blueprint)
        const saved =
            phase !== run.phase || !same(encounter, run.encounter) ? this.#save(run, { ...run, phase, encounter }) : run
        for (const member of activeSharedMembers(run)) {
            for (const frame of result.frames) c.pushTo(member.id, frame.name, frame.value)
            const packet = result.report(member.id)
            if (packet.battle_info.length) c.pushTo(member.id, 'SCProtoBattleInfoReduceNtf', packet)
            if (!same(encounter.damage_by_player, run.encounter.damage_by_player))
                c.pushTo(member.id, 'SCProtoMultiCampaignPlayerDmgInfoSync', this.damageSnapshot(c))
        }
        for (const id of result.spawnedDead) this.#finishSharedRelations(c, saved, { ids: [id] })
        if (advanced) {
            this.#finishSharedRelations(c, run, group)
            const states = phase === 'complete' ? this.#settlePersonalVictories(c, saved, true) : undefined
            this.#publishStage(c, run, encounter, blueprint, previousControl, states)
        }
    }
    rescueActors(c, request, reduce) {
        const { run } = this.requireScene(c)
        ensure(
            run.phase === 'playing' || run.phase === 'complete',
            'Shared rescue is not available in this phase',
            ErrorCode.TeamWaitStateSync,
        )
        ensure(
            this.db.inTransaction && typeof c.editPlayer === 'function',
            'Shared rescue requires an atomic participant transaction',
            ErrorCode.GameConfig,
        )
        const contexts = new Map([[c.id, c]]),
            states = new Map([[c.id, c.state]])
        const stateOf = (id) => {
                if (!states.has(id))
                    states.set(
                        id,
                        this.store.read(id, (value) => structuredClone(value)),
                    )
                return states.get(id)
            },
            target = (value) => {
                const id = u64(value),
                    owners = activeSharedMembers(run).filter((member) =>
                        currentMapFormation(stateOf(member.id)).heroes.some((hero) => String(hero.guid) === id),
                    )
                ensure(owners.length === 1, 'Shared rescue target is not an admitted hero', ErrorCode.InvalidTarget)
                const owner = owners[0]
                ensure(
                    this.#readyConnection(run, owner),
                    'Shared rescue target connection is not ready',
                    ErrorCode.TeamTargetChanged,
                )
                if (!contexts.has(owner.id)) {
                    const state = c.editPlayer(owner.id),
                        context = { ...c, id: owner.id, state, combatSessionId: this.teams.connectionKey(owner.id) }
                    const bound = this.requireScene(context)
                    ensure(
                        bound.run.id === run.id && bound.run.generation === run.generation,
                        'Rescue target left the shared scene',
                        ErrorCode.TeamTargetChanged,
                    )
                    contexts.set(owner.id, context)
                    states.set(owner.id, state)
                }
                return contexts.get(owner.id)
            },
            completed = (id) => {
                for (const member of activeSharedMembers(run)) {
                    const links = stateOf(member.id).combat?.rescueSources
                    if (!links || !Object.values(links).includes(id)) continue
                    const state =
                        member.id === c.id ? c.state : (contexts.get(member.id)?.state ?? c.editPlayer(member.id))
                    state.combat.rescueSources = Object.fromEntries(Object.entries(links).filter(([, to]) => to !== id))
                    states.set(member.id, state)
                }
            }
        const caller = run.members.find((member) => member.id === c.id)
        ensure(this.#readyConnection(run, caller), 'Rescuer connection is not ready', ErrorCode.TeamWaitStateSync)
        return reduce({ ...c, sharedRescue: { target, completed } }, request)
    }
    #publishControl(c, recipient, encounter, blueprint) {
        const control = encounter.control
        if (!control) return
        const group = blueprint.groups[control.object_id],
            agent_uid = ((3n << 56n) | BigInt(control.object_id)).toString()
        c.pushTo(recipient, 'SCProtoObjAppearNtf', {
            agent_uid,
            agent_type: 4,
            obj: { obj_id: control.object_id, obj_type: 3 },
            lv: blueprint.entities[group.ids[0]].level,
        })
        if (recipient === control.player_id)
            c.pushTo(recipient, 'SCProtoControlChangeByAddNtf', { agent_uid, cli_data: { uuid: agent_uid } })
    }
    replayEncounterControl(c) {
        const { room, run } = this.requireScene(c),
            control = run.encounter?.control
        if (!control) return
        if (control.player_id !== c.id)
            c.pushTo(c.id, 'SCProtoControlChangeByDelNtf', {
                agent_uid: ((3n << 56n) | BigInt(control.object_id)).toString(),
            })
        ensure(
            this.teams.isOnline(control.player_id) &&
                digest(this.teams.connectionKey(control.player_id) ?? '') === control.connection_hash,
            'Shared NPC controller connection changed',
            ErrorCode.TeamTargetChanged,
        )
        this.#publishControl(
            c,
            c.id,
            run.encounter,
            sharedEncounterBlueprint(
                this.teams.tables,
                compileSharedTeamTarget(this.teams.tables, room),
                run.members.length,
            ),
        )
    }
    noteProxyReport(c) {
        this.ensureEncounter(c)
        const { run } = this.requireScene(c),
            member = run.members.find((value) => value.id === c.id)
        if (!run.encounter.proxy_reports[c.id]) {
            ensure(uint(c.now), 'Shared proxy report clock is malformed', ErrorCode.GameConfig)
            const encounter = {
                ...run.encounter,
                proxy_reports: {
                    ...run.encounter.proxy_reports,
                    [c.id]: {
                        generation: run.generation,
                        lease: member.lease,
                        connection_hash: sharedConnectionHash(member),
                        at: c.now,
                    },
                },
            }
            if (encounter.pending_control !== undefined) {
                ensure(
                    run.phase === 'playing' && !encounter.control,
                    'Pending shared control is inconsistent',
                    ErrorCode.GameConfig,
                )
                ensure(
                    positive((encounter.control_epoch ?? 0) + 1),
                    'Shared control epoch exhausted',
                    ErrorCode.GameConfig,
                )
                encounter.control_epoch++
                encounter.control = {
                    ...encounter.control_history[encounter.pending_control],
                    player_id: c.id,
                    lease: member.lease,
                    connection_hash: sharedConnectionHash(member),
                    epoch: encounter.control_epoch,
                    granted_at: c.now,
                }
                encounter.control_history = {
                    ...encounter.control_history,
                    [encounter.pending_control]: { ...encounter.control },
                }
                delete encounter.pending_control
            }
            this.#save(run, { ...run, encounter })
            if (member.connection_hashes?.length > 1) {
                const appearance = {
                    agent_uid: run.player_agents[c.id],
                    agent_type: 1,
                    player: currentOtherPlayerInfo(this.teams.tables, c.state, c.id, c.now),
                }
                for (const other of activeSharedMembers(run))
                    if (other.id !== c.id && this.#readyConnection(run, other))
                        c.pushTo(other.id, 'SCProtoObjAppearNtf', appearance)
            }
        }
        return this.proxyReportStatus(c)
    }
    proxyReportStatus(c) {
        const { run } = this.requireScene(c)
        ensure(run.encounter, 'Shared encounter has not been initialized', ErrorCode.FunctionClosed)
        const pending = activeSharedMembers(run)
            .filter((member) => {
                const report = run.encounter.proxy_reports[member.id],
                    connection = this.teams.connectionKey(member.id)
                return (
                    !report ||
                    !this.teams.isOnline(member.id) ||
                    !key(connection) ||
                    digest(connection) !== report.connection_hash
                )
            })
            .map((member) => member.id)
        return { all_current: pending.length === 0, pending }
    }
}
