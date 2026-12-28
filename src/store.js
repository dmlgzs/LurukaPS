import { equalData } from './plain-data.js'
import {
    CombatLayout,
    copySceneRoot,
    createLayout,
    ensureLayoutColumns,
    indexedMap,
    derivedCombat,
    sessionCombat,
    requestChangeSources,
} from './combat-layout.js'
import { changedFields, copyChanged, lentFields, lentCooldowns, queryDraft, readDraftField } from './query-draft.js'
import { recordRequestSources } from './request-writes.js'
import { manageWorld, worldView } from './world-object-draft.js'
import { managePets } from './roster-draft.js'
import { copyWithTrackedRows, forkAchievementSources, invalidateAchievementSources } from './dirty-rows.js'
import { watchAchievementWrites } from './achievement-write-sources.js'
import { createHistoryIndex, historyReader, copyDecoded } from './entity-layout.js'
import { homeDeadlines } from './home-deadlines.js'
import {
    sealDamageJournal,
    BreakReceiptSnapshot,
    savedEffects,
    restoreDamageJournal,
    sharesDamageJournal,
    reusableDamageRecord,
    forkCombatJournal,
    journalCount,
} from './damage-journal.js'
import { serialize } from 'node:v8'
import { sealSession, openSession } from './session-snapshot.js'
import { isDeepStrictEqual } from 'node:util'
import { selectJournalMode } from './journal-mode.js'
import { matchesEnergyRoster } from './roster-index.js'
import { playerWriter, batchCommitted } from './player-writer.js'
import { randomUUID, createHash } from 'node:crypto'
import { PlayerSections, createLegacySections } from './player-sections.js'
import { Worker } from 'node:worker_threads'
import { ErrorCode } from './error-codes.js'
import { isSealedWrite } from './borrowed-state.js'
import { publicProfile } from './public-profile.js'
import { profileColumns, coreProfile, coreBasic } from './player-core-layout.js'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
// At most eight entries. Recompute the budget on insertion so all eviction paths stay independent.
function retainSnapshot(cache, id, revision, { json: state, sections, index }) {
    if (index?.header || cache.size >= 8) return
    let remaining = 8 * 1024 * 1024
    for (const row of cache.values()) remaining -= row.chars
    const chars = Object.values(sections).reduce((n, text) => n + text.length, state.length)
    if (chars <= remaining) cache.set(id, { state, revision, sections, chars })
}
// Committed records are replaced, not mutated, by the combat journal. Keep
// unchanged rows, but detach new rows and any nested ability snapshots.
function copyJournal(rows, previous, retain = false) {
    const copy = Object.create(null)
    for (const id of Object.keys(rows)) {
        const row = rows[id]
        if ((retain && reusableDamageRecord(row)) || row === previous?.[id]) {
            copy[id] = row
            continue
        }
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
            copy[id] = structuredClone(row)
            continue
        }
        const saved = (copy[id] = { ...row })
        for (const key in saved) {
            const value = saved[key]
            if (value && typeof value === 'object')
                saved[key] =
                    key === 'snapshot' &&
                    Object.getPrototypeOf(value) === Object.prototype &&
                    !Object.keys(value).length
                        ? {}
                        : structuredClone(value)
        }
    }
    return Object.setPrototypeOf(copy, Object.prototype)
}
// Never send live indexes, connection data, journals or read tokens.
const writerRows = (rows) =>
    rows.map(({ id, revision, logs, json, changes }) => ({ id, revision, logs, json, changes }))
// Only session telemetry and counters keyed by this exact connection.
// Unknown legacy shapes and all cross-connection receipts remain durable.
function connectionField(key, value, scope, ownsSummons) {
    switch (key) {
        case 'summonRequests':
        case 'summonSession':
            // The next connection rebuilds this pair before its first
            // summon. Actor records remain available for cleanup.
            return ownsSummons
        case 'hurt_receipts':
        case 'hitSpRecovery':
            return value?.scope === scope
        case 'energyTrace':
            return Array.isArray(value) && value.length <= 24
        case 'nearDeathReports':
            return Array.isArray(value) && value.length <= 48
        case 'kiboDuelTreeReport':
            return Array.isArray(value?.guids) && value.guids.length <= 256 && Number.isSafeInteger(value.received_at)
        default:
            return false
    }
}
const bossTrace = (value) => Array.isArray(value) && value.length <= 32
const presenceFields = new Set(['worldObjectAoi', 'combatEnemyPresentations'])
const movementPaths = ['world.pos', 'world.angle', 'world.area_id', 'world.fall_recovery']
const admissionBranches = new Map([['combat', new Set(['enemyActivations', 'nextEnemyGeneration'])]])
const calendarFields = new Set([...presenceFields, 'worldObjects', 'worldDailyCollectionClock', 'battlePass'])
// A detached synchronous draft may have cloned a previously sealed cache.
// Never infer provenance from the shape of a legacy row alone.
function derivedEnergy(state, connection) {
    const battle = state.combat
    if (!connection || state.sharedTeamRun || battle?.npcDuel || battle?.energyModel !== 3 || !battle.energySpecs)
        return
    const { energySpecs, energyActorKey } = battle
    if (matchesEnergyRoster(energySpecs, energyActorKey)) return { energySpecs, energyActorKey }
    const previous = connection.energy
    if (previous && previous.energyActorKey === energyActorKey && equalData(previous.energySpecs, energySpecs))
        return previous
}
// Reading a journal through its field would flatten the shared one.
function plainJournal(journal) {
    if (!journal) return
    const copy = {}
    return JSON.parse(
        JSON.stringify(restoreDamageJournal(copy, journal, true, copyJournal) ? copy.breakDamageElements : journal),
    )
}
function mergeRequestPrefix(snap, prefix) {
    if (!prefix) return snap
    snap.json ??= prefix.json
    const merge = (before, after) => {
        const values = new Map()
        for (const input of [before, after])
            for (let i = 0; i < input.length; i += 2) values.set(input[i], input[i + 1])
        return [...values].flat()
    }
    snap.changes = {
        core: merge(prefix.changes.core, snap.changes.core),
        position: merge(prefix.changes.position, snap.changes.position),
        rows: [...prefix.changes.rows, ...snap.changes.rows],
        collections: [...prefix.changes.collections, ...snap.changes.collections],
    }
    return snap
}
// Running totals of unfinished achievements and the combo display. Both are
// telemetry of a fight that itself waits for the timed save. Reaching or
// claiming an achievement is not among them.
const progressFields = (name, branch) => (branch === 'combat' ? name === 'combo' : (branch ?? name) === 'achievements')
const totals = new Set(['value', 'leafCounts'])
const sameExcept = (before, after, except) =>
    Object.keys(before).length === Object.keys(after).length &&
    Object.keys(after).every(
        (key) => Object.hasOwn(before, key) && (except.has(key) || readDraftField(after, key) === before[key]),
    )
function onlyProgress(draft, more) {
    const paths = draft.touched?.(more ? (...field) => progressFields(...field) || more(...field) : progressFields)
    // A request that changed nothing keeps its own path, which also records
    // what a later scene refresh may skip. A repeated fight notice has no such
    // use for the disk.
    if (!paths?.length) return !!paths && !!more
    if (!paths.some(([branch]) => branch === 'achievements')) return true
    const before = draft.source.achievements,
        after = readDraftField(draft.state, 'achievements')
    if (!before || !after || !sameExcept(before, after, new Set(['entries']))) return false
    const old = readDraftField(before, 'entries'),
        entries = readDraftField(after, 'entries')
    return (
        Object.keys(old).every((id) => Object.hasOwn(entries, id)) &&
        Object.keys(entries).every((id) => {
            const prior = old[id],
                next = entries[id]
            // A fight notice may also be the first to count towards one.
            if (!prior) return !!more && !next.finishTime && !next.claimed
            return equalData(next, prior) || (!next.finishTime && sameExcept(prior, next, totals))
        })
    )
}
// Damage-element attribution lives for this Store. Real connection-scoped
// receipts can only match that connection. Cross-session Break stays durable.
export class Store {
    #requestInputs = new Map()
    requestSources(id) {
        const inputs = this.#requestInputs.get(id)
        if (!inputs) return new Map()
        const receipt = new Map(inputs.paths)
        // Only a captured receipt needs a new write epoch. Repeated writes
        // before the next reader remain one dirty source, not one allocation.
        inputs.version = Symbol('request input epoch')
        return receipt
    }
    acknowledgeRequestSources(id, receipt) {
        const inputs = this.#requestInputs.get(id)
        if (!inputs || !receipt) return
        for (const [path, version] of receipt) if (inputs.paths.get(path) === version) inputs.paths.delete(path)
        if (!inputs.paths.size) this.#requestInputs.delete(id)
    }
    #markRequestSources(id, changed) {
        if (this.layoutVersion !== 5 || !this.#connections.has(id) || !changed?.length) return
        let inputs = this.#requestInputs.get(id)
        if (!inputs)
            this.#requestInputs.set(id, (inputs = { paths: new Map(), version: Symbol('request input epoch') }))
        const { paths, version } = inputs
        if (paths.has('*')) {
            if (paths.get('*') !== version) paths.set('*', version)
            return
        }
        if (changed.includes('*') || paths.size + changed.length > 256) {
            paths.clear()
            paths.set('*', version)
            return
        }
        for (const path of changed) paths.set(path, version)
    }
    #sections
    #lock
    #wal = false
    #connections = new Map()
    #conflicts = new Map()
    #failedRevisions
    #totalChanges
    #checkRevisions(rows) {
        if (this.layoutVersion !== 5) return
        // Only on failure, after rollback or before this player's first
        // UPDATE. A failed child-row write must never quarantine a good ID.
        this.#failedRevisions ??= this.db.prepare(
            'SELECT x.key AS idx,p.revision AS actual FROM json_each(?) x LEFT JOIN players p ON p.account_id=x.value',
        )
        for (const { idx, actual } of this.#failedRevisions.all(JSON.stringify(rows.map((r) => r.id)))) {
            const { id, revision: expected } = rows[idx]
            if (actual === expected || this.#conflicts.has(id) || (actual === null && !this.pending.has(id))) continue
            const error = Error(
                `Player revision mismatch: ${id} (expected ${expected}, found ${actual ?? 'missing'}); writes frozen`,
            )
            this.#conflicts.set(id, error)
            console.warn(error.message)
        }
    }
    #assertWritable(id) {
        const error = this.#conflicts.get(id)
        if (error) throw error
    }
    #snapshot(id, state, revision, baseline, connection = this.#connections.get(id)) {
        this.#assertWritable(id)
        try {
            const snap = this.#pack(id, state, revision, baseline, connection)
            if (snap.index) snap.index.sourceChanges = snap.changes
            return snap
        } catch (error) {
            this.#checkRevisions([{ id, revision }])
            throw error
        }
    }
    // Only the v5 layout keeps its rows; older files are always saved whole.
    #online(id) {
        return this.layoutVersion === 5 ? this.#sections.onlineIndex(id) : undefined
    }
    // The rows of a timed save, and the state they will describe once saved.
    #waiting(id, draft, connection = this.#connections.get(id)) {
        const snap = this.#pendingSnapshot(id, draft, connection)
        if (snap.index && !this.#savedStates.has(snap.index)) {
            this.#savedStates.set(snap.index, draft.state)
            // A move copies nothing but the world.
            const base = draft.movementOnly && connection && this.#committed(connection, this.#online(id))
            if (base && this.#adopted.has(base)) this.#adopted.add(draft.state)
        }
        return snap
    }
    #pendingSnapshot(id, draft, connection = this.#connections.get(id)) {
        const { state, revision } = draft
        if (draft.scene && connection?.revision === revision && draft.scene.index.session?.scope === connection.scope) {
            this.#assertWritable(id)
            return draft.scene
        }
        // A first online save must also retire legacy connection-scoped
        // telemetry. Never borrow another session's committed projection.
        const base = draft.beforeMove?.index.session ?? connection
        if (
            (draft.movementOnly || draft.beforeMove?.index.session) &&
            connection?.revision === revision &&
            this.#connections.get(id) === connection &&
            base.scope === connection.scope
        ) {
            this.#assertWritable(id)
            const snap = this.#sections.packMovement(id, revision, state.world, draft.beforeMove)
            if (snap) {
                const live = this.#journals.get(id)
                if (live?.revision === revision) snap.journal = live.journal
                // Pin a new root and detach only the moved world. Never publish
                // the mutable deferred draft or retain previous generations.
                if (base.resident && base.observation) {
                    const next = copySceneRoot(base.resident.state)
                    next.world = structuredClone(state.world)
                    const resident = { header: snap.index.header, state: next }
                    snap.index.session = forkAchievementSources(state, { ...base, resident })
                } else snap.index.session = connection
                return snap
            }
        }
        if (draft.requestWrites)
            return this.#pack(id, state, revision, undefined, connection, draft.requestWrites, draft.beforeWrite)
        return (
            this.#waitingSnapshot(id, draft, connection) ?? this.#snapshot(id, state, revision, undefined, connection)
        )
    }
    // An ordinary request usually changes a few clocks and flags. Save just
    // those on top of the committed rows, and derive the next accepted state
    // from the one it started with instead of from every field.
    #fieldSnapshot(id, draft) {
        const connection = this.#connections.get(id),
            index = this.#online(id)
        if (!draft.touched || !index?.header || connection?.revision !== draft.revision) return
        // Moves or reports still waiting to be saved belong to this save too.
        const pending = this.pending.get(id),
            base = pending ? this.#committed(connection, index) : draft.baseline === index && draft.source
        if (!base) return
        const alone = (name, branch) => this.#sections.storedAlone(name, branch),
            paths = draft.touched(alone)
        if (!paths) return
        if (pending) {
            const earlier = changedFields(base, draft.source, alone)
            if (!earlier) return
            const known = new Set(paths.map((path) => path.join('.')))
            for (const path of earlier) if (!known.has(path.join('.'))) paths.push(path)
        }
        return this.#packFields(id, draft.patched(paths), draft, base, paths, connection)
    }
    // The same for state that waited for the next timed save.
    #waitingSnapshot(id, draft, connection) {
        const index = this.#online(id)
        if (!index?.header || connection?.revision !== draft.revision || this.#connections.get(id) !== connection)
            return
        const base = this.#committed(connection, index),
            paths = base && changedFields(base, draft.state, (name, branch) => this.#sections.storedAlone(name, branch))
        if (paths) return this.#packFields(id, copyChanged(draft.state, paths), draft, base, paths, connection)
    }
    // `state` is private and differs from `base`, the committed one, in `paths`.
    #packFields(id, state, draft, base, paths, connection) {
        const { revision } = draft,
            live = this.#journals.get(id)
        if (paths.length > 96 || (live ? live.revision !== revision : base.combat?.breakDamageElements)) return
        const fought = paths.flatMap(([branch, name]) => (branch === 'combat' ? name : []))
        let { energy, values } = connection,
            journal = live?.journal
        if (fought.some((name) => derivedCombat.has(name))) {
            // Rows exist only while there is a roster that cannot be derived.
            const absent = (combat) => ![...derivedCombat].some((name) => Object.hasOwn(combat, name))
            if (!energy && !absent(base.combat)) return
            energy = derivedEnergy(state, connection)
            if (!energy && !absent(state.combat)) return
            if (energy && Object.isFrozen(energy.energySpecs)) state.combat.energySpecs = energy.energySpecs
        }
        if (fought.some((name) => sessionCombat.has(name))) {
            const { scope, token } = connection,
                battle = state.combat,
                owns = battle.summonSession === token,
                kept = (combat, key) => !Object.hasOwn(combat, key) || connectionField(key, combat[key], scope, owns)
            if (!fought.every((key) => !sessionCombat.has(key) || (kept(base.combat, key) && kept(battle, key)))) return
            const session = {}
            if (bossTrace(state.bossBattleTrace)) session.bossBattleTrace = state.bossBattleTrace
            for (const key of Object.keys(battle))
                if (
                    (sessionCombat.has(key) || key === 'summonSession') &&
                    connectionField(key, battle[key], scope, owns)
                )
                    (session.combat ??= {})[key] = battle[key]
            values = Object.keys(session).length ? sealSession(session) : undefined
        }
        if (fought.includes('breakDamageElements')) {
            journal = sealDamageJournal(state.combat)
            const flat = !journal && state.combat.breakDamageElements
            if (flat) journal = copyJournal(flat, live?.journal, true)
        }
        const snap = this.#sections.packFields(id, state, base, revision, paths)
        if (!snap) return
        if (CombatLayout.verifyCarried) {
            const full = this.#pack(id, state, revision, undefined, connection),
                { scope } = connection
            this.#sections.checkFields(id, full.saved, revision, snap)
            const kept = full.index.session
            if (
                kept.scope !== scope ||
                !isDeepStrictEqual(kept.values && openSession(kept.values), values && openSession(values)) ||
                !isDeepStrictEqual(kept.energy, energy) ||
                !isDeepStrictEqual(plainJournal(full.journal), plainJournal(journal))
            )
                throw Error('Reused connection data differs from a full save')
        }
        if (journal) {
            snap.journal = journal
            if (Number.isSafeInteger(state.combat?.runtimeEpoch)) snap.index.journalEpoch = state.combat.runtimeEpoch
        }
        snap.index.sourceChanges = snap.changes
        snap.index.session = forkAchievementSources(draft.state, {
            scope: connection.scope,
            values,
            energy,
        })
        // A decoded state has copies of its own, which adopt() still replaces.
        if (this.#adopted.has(base)) this.#adopted.add(state)
        this.#savedStates.set(snap.index, forkAchievementSources(draft.state, state, true))
        return snap
    }
    // The state the online rows describe, in the form later requests share.
    #committed({ accepted, resident, committed }, index) {
        if (!index?.header) return
        if (accepted?.index === index) return accepted.state
        if (committed?.index === index) return committed.state
        if (resident?.header === index.header) return resident.state
    }
    // What a waiting save stored. Never changed again: later edits copy it.
    #savedStates = new WeakMap()
    // Accepted states that already carry the rows of their own revision.
    #adopted = new WeakSet()
    #pack(id, state, revision, baseline, connection, requestWrites, beforeWrite) {
        const project = (state) =>
            requestWrites
                ? mergeRequestPrefix(
                      this.#sections.packRequestWrites(
                          id,
                          state,
                          revision,
                          requestWrites,
                          beforeWrite,
                          this.#savedRow(id),
                      ),
                      beforeWrite,
                  )
                : this.#sections.pack(id, state, revision, baseline, lent)
        const battle = state.combat,
            roots = lentFields(state),
            fields = roots?.has('combat') ? new Set(Object.keys(battle ?? {})) : lentFields(battle),
            lent = roots && {
                roots,
                fields,
                cooldowns: roots.has('combat') ? battle?.heroCooldowns?.actors : lentCooldowns(battle),
            }
        if (!connection && (!battle || !Object.hasOwn(battle, 'breakDamageElements'))) return project(state)
        const energy = derivedEnergy(state, connection)
        // An equal detached copy would be compared again by every later save.
        if (energy && energy.energySpecs !== battle.energySpecs) {
            const field = Object.getOwnPropertyDescriptor(battle, 'energySpecs')
            if (field?.writable && Object.isFrozen(energy.energySpecs)) battle.energySpecs = energy.energySpecs
        }
        // Only the persistence projection uses this plain dictionary.
        const saved = Object.assign(Object.create(null), state),
            session = {}
        if (connection && bossTrace(state.bossBattleTrace)) {
            session.bossBattleTrace = state.bossBattleTrace
            delete saved.bossBattleTrace
        }
        if (battle && typeof battle === 'object' && !Array.isArray(battle)) {
            const combat = (saved.combat = Object.create(null))
            const ownsSummons = battle.summonSession === connection?.token
            for (const key of Object.keys(battle)) {
                if (key === 'breakDamageElements') continue
                if (energy && (key === 'energySpecs' || key === 'energyActorKey')) continue
                const value =
                    key === 'serverBreakHurtReceipts' && this.layoutVersion === 5
                        ? BreakReceiptSnapshot.from(battle, !!lent && fields?.has(key))
                        : key === 'elements' && this.layoutVersion === 5
                          ? savedEffects(battle, !!lent && fields?.has(key))
                          : battle[key]
                if (connection && connectionField(key, value, connection.scope, ownsSummons))
                    (session.combat ??= {})[key] = value
                else combat[key] = value
            }
        }
        const snap = project(saved)
        if (CombatLayout.verifyCarried) snap.saved = saved
        const sealed = battle && this.layoutVersion === 5 && sealDamageJournal(battle)
        if (sealed) snap.journal = sealed
        else if (battle?.breakDamageElements)
            snap.journal = copyJournal(
                battle.breakDamageElements,
                this.#journals.get(id)?.journal,
                this.layoutVersion === 5,
            )
        if (snap.journal && snap.index && Number.isSafeInteger(battle.runtimeEpoch))
            snap.index.journalEpoch = battle.runtimeEpoch
        // The private index never crosses the worker boundary. Publication
        // below is shared by synchronous, deferred and related-player saves.
        const values = Object.keys(session).length ? sealSession(session) : undefined
        // Stage only on the private generation. A failed save never publishes
        // its dirty sources to the live connection or the SQLite worker.
        if (connection) snap.index.session = forkAchievementSources(state, { scope: connection.scope, values, energy })
        return snap
    }
    #sql
    #deadlines
    dueHomes(now) {
        if (this.layoutVersion !== 5) return []
        if (!Number.isSafeInteger(now) || now < 0) throw Error('Invalid home deadline clock')
        this.#deadlines ??= homeDeadlines(this.db)
        return this.#deadlines.all({ now }).filter((row) => !this.pending.has(row.account_id))
    }
    #journals = new Map()
    #publish(id, revision, journal, index, newerDraft, logicalChange = true) {
        if (logicalChange)
            this.#markRequestSources(
                id,
                index?.requestSources ?? (index?.sourceChanges ? requestChangeSources(index.sourceChanges) : ['*']),
            )
        if (index) {
            delete index.requestSources
            delete index.sourceChanges
        }
        if (this.#maps.has(id)) this.#locate(id, newerDraft ? newerDraft.state.world?.map_id : indexedMap(index))
        const connection = this.#connections.get(id)
        if (connection) {
            connection.accepted = undefined
            connection.committed = undefined
            connection.revision = revision
            const session = index?.session?.scope === connection.scope ? index.session : undefined
            connection.values = session?.values
            connection.energy = session?.energy
            connection.observation = session === connection ? undefined : session?.observation
            connection.resident = session === connection ? undefined : session?.resident
            forkAchievementSources(session, connection)
        }
        if (index?.session) delete index.session
        if (index) this.#sections.publish(id, revision, index)
        if (connection?.resident && this.#sections.onlineRow(id) !== connection.resident.header)
            connection.resident = undefined
        if (journal) this.#journals.set(id, { revision, journal, epoch: index?.journalEpoch })
        else this.#journals.delete(id)
    }
    #decode(id, row, borrow = false, transaction) {
        const state = JSON.parse(row.state)
        const baseline = this.#sections.restore(id, row, state, borrow, transaction)
        if (transaction) transaction.baseline = baseline
        return this.#restoreRuntime(id, row.revision, state, borrow)
    }
    #restoreRuntime(id, revision, state, borrow = true, snapshot) {
        const connection = this.#connections.get(id)
        const current = snapshot ?? (connection?.revision === revision ? connection : undefined)
        if (current?.values) {
            const session = openSession(current.values)
            if (session.combat) Object.assign(state.combat, session.combat)
            if (session.bossBattleTrace) state.bossBattleTrace = session.bossBattleTrace
        }
        if (current) forkAchievementSources(current, state, true)
        if (state.combat) {
            if (current?.energy) Object.assign(state.combat, borrow ? current.energy : structuredClone(current.energy))
            const live = this.#journals.get(id)
            if (live?.revision !== revision) delete state.combat.breakDamageElements
            else if (!restoreDamageJournal(state.combat, live.journal, borrow, copyJournal))
                state.combat.breakDamageElements = borrow ? live.journal : copyJournal(live.journal)
        }
        return state
    }

    // One flush interval, at most eight strings sharing 16 MiB of UTF-16.
    // Keep the committed JSON, never a mutable reference to a former draft.
    #flushed = new Map()

    #pendingLimit = Infinity
    #scheduled = false
    static #acquire(filename) {
        const file = path.resolve(filename)
        const lock = new Database(file + '.lock', { timeout: 0 })
        try {
            // The current .lock file is the sole server ownership guard.
            lock.exec('BEGIN EXCLUSIVE')
            return lock
        } catch (error) {
            lock.close()
            if (error.code !== 'SQLITE_BUSY' && error.code !== 'SQLITE_LOCKED') throw error
            throw Error('Player database already in use', { cause: error })
        }
    }
    static async openServer(filename, options, logger = console) {
        const settings = { ...options, layoutVersion: 5, exclusive: false }
        if (filename === ':memory:') return new Store(filename, settings)
        const file = path.resolve(filename)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        const lock = Store.#acquire(file)
        try {
            const { prepareStorage } = await import('./storage-upgrade.js')
            await prepareStorage(file, logger)
            const store = new Store(file, {
                ...settings,
                journalMode: selectJournalMode(options?.journalMode, file, logger),
            })
            store.#lock = lock
            return store
        } catch (error) {
            lock.close()
            throw error
        }
    }
    constructor(
        filename,
        {
            flushIntervalMs = 5000,
            exclusive = false,
            layoutVersion,
            maxPendingAccounts = 64,
            journalMode = 'delete',
        } = {},
    ) {
        if (journalMode !== 'delete' && journalMode !== 'wal') throw Error('Unknown database journal mode')
        if (!Number.isInteger(flushIntervalMs) || flushIntervalMs < 1000 || flushIntervalMs > 60000)
            throw Error('Invalid deferred flush interval')
        if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true })
        if (exclusive && filename !== ':memory:') this.#lock = Store.#acquire(filename)
        try {
            this.#open(filename, flushIntervalMs, layoutVersion, maxPendingAccounts, journalMode)
        } catch (error) {
            this.db?.close()
            this.#lock?.close()
            throw error
        }
    }
    #open(filename, flushIntervalMs, layoutVersion, maxPendingAccounts, journalMode) {
        this.db = new Database(filename)
        this.db.pragma('foreign_keys = ON')
        this.db.pragma('busy_timeout = 5000')
        // DELETE also works on VMware shared folders and leaves a single file for
        // offline tools. The server asks for WAL after checking the location.
        this.#wal = this.db.pragma('journal_mode = ' + journalMode, { simple: true }) === 'wal'
        // better-sqlite3 lowers this to NORMAL for WAL. Accepted commits must
        // still survive a power loss, exactly as they did with DELETE.
        this.db.pragma('synchronous = FULL')
        // Leave routine checkpoints to the writer thread. This bound only
        // applies if that thread has had nothing to write for a long time.
        if (this.#wal) this.db.pragma('wal_autocheckpoint = 8000')
        const version = this.db.pragma('user_version', { simple: true })
        if (layoutVersion !== undefined && layoutVersion !== 5 && layoutVersion !== 4)
            throw Error('Unknown storage layout')
        if (layoutVersion && version && layoutVersion !== version)
            throw Error('Use offline migration to change storage layout')
        // A new file gets the layout the server uses. Older files are opened as
        // they are: only openServer and the offline tools migrate them.
        const blank = version === 0 && !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()
        this.layoutVersion = version === 5 || (layoutVersion ?? (blank ? 5 : 4)) === 5 ? 5 : 4
        if (this.layoutVersion === 5) {
            if (!Number.isSafeInteger(maxPendingAccounts) || maxPendingAccounts < 1)
                throw Error('Invalid pending account limit')
            this.#pendingLimit = maxPendingAccounts
        }
        if (version === 0 && layoutVersion === 5 && !blank) throw Error('New storage requires an empty file')
        if (version > 5) throw Error(`Database schema ${version} is newer than this server`)
        this.db.transaction(() => {
            this.db
                .exec(`CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY AUTOINCREMENT, open_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS players(account_id INTEGER PRIMARY KEY REFERENCES accounts(id), state TEXT NOT NULL CHECK(json_valid(state)), revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS request_log(id INTEGER PRIMARY KEY, account_id INTEGER, message_id INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sequences(name TEXT PRIMARY KEY,value INTEGER NOT NULL CHECK(value>=0));
      CREATE TABLE IF NOT EXISTS chat_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,sender_id INTEGER NOT NULL REFERENCES accounts(id),chat_type INTEGER NOT NULL,target_id TEXT NOT NULL,scope_map INTEGER NOT NULL DEFAULT 0,payload TEXT NOT NULL CHECK(json_valid(payload)));
      CREATE INDEX IF NOT EXISTS chat_sender ON chat_messages(chat_type,sender_id,id);
      CREATE INDEX IF NOT EXISTS chat_target ON chat_messages(chat_type,target_id,id);
      `)
            if (this.layoutVersion === 4) createLegacySections(this.db)
            if (
                version === 5 &&
                !this.db.prepare("SELECT 1 FROM pragma_table_info('players') WHERE name='layout_version'").get()
            )
                throw Error('Experimental v5 layout detected. Export with its original version before import.')
            if (this.layoutVersion === 5 && version === 0) createLayout(this.db)
            if (version === 5) {
                createHistoryIndex(this.db)
                ensureLayoutColumns(this.db)
            }
            if (version !== this.layoutVersion) this.db.pragma('user_version = ' + this.layoutVersion)
        })()
        this.#sections =
            this.layoutVersion === 5
                ? new CombatLayout(this.db, (id) => this.pending.has(id))
                : new PlayerSections(this.db)
        this.accountByOpen = this.db.prepare('SELECT * FROM accounts WHERE open_id=?')
        this.playerById = this.db.prepare('SELECT state,revision FROM players WHERE account_id=?')
        this.playerExistence = this.db.prepare('SELECT 1 AS found FROM players WHERE account_id=?')
        this.#sql = playerWriter(this.db, this.#sections.write, (id, revision) =>
            this.#checkRevisions([{ id, revision }]),
        )
        this.savePlayer = this.#sql.savePlayer
        this.log = this.#sql.log
        this.pending = new Map()
        this.savedReadTokens = new Map()
        this.pendingReadTokens = new WeakMap()
        this.readSnapshots = new WeakMap()
        this.flushTimer = setInterval(() => this.#flushTick(), flushIntervalMs)
        this.flushTimer.unref()
    }
    async #flushTick() {
        if (this.#flight) return
        if (
            this.#conflicts.size &&
            this.pending.size &&
            Array.from(this.pending.keys()).every((id) => this.#conflicts.has(id))
        )
            return
        try {
            await this.flushDeferred()
        } catch (error) {
            console.warn(`Deferred player flush: ${error.message}`)
        }
    }
    login(openId, factory, { identityOnly = false } = {}) {
        if (this.#flight?.direct) this.#finishFlush()
        if (typeof openId !== 'string' || !openId.trim() || Buffer.byteLength(openId) > 128)
            throw Error('Invalid open_id')
        let verified
        const result = this.db
            .transaction(() => {
                let account = this.accountByOpen.get(openId)
                if (!account) {
                    const id = Number(
                        this.db.prepare('INSERT INTO accounts(open_id,created_at) VALUES(?,?)').run(openId, Date.now())
                            .lastInsertRowid,
                    )
                    account = { id, open_id: openId }
                    const initial = this.#snapshot(id, factory(id, openId), 0)
                    this.db
                        .prepare('INSERT INTO players(account_id,state,updated_at) VALUES(?,?,?)')
                        .run(id, initial.json, Date.now())
                    this.#sections.write(id, initial.changes)
                }
                const id = account.id
                if (!identityOnly || this.layoutVersion !== 5) return { id, ...this.load(id) }
                this.#assertWritable(id)
                if (!this.pending.has(id)) {
                    const row = this.playerById.get(id)
                    if (!row) throw Error('Player not found')
                    if (!this.#sections.verifiedLogin(id, row.revision)) {
                        verified = this.#sections.validateLogin(id, row)
                    }
                }
                return { id }
            })
            .immediate()
        // Login and EnterGame only consume the ID. Publish the checked row
        // index after commit, never the caller's mutable decoded state.
        if (verified && !this.db.inTransaction) {
            verified.loginVerified = true
            this.#sections.publish(result.id, verified.revision, verified)
        }
        return result
    }
    // Opaque cache keys, not SQL revisions: deferred records deliberately keep
    // their saved revision until flush. Tokens never retain a large old state.
    readCacheToken(id) {
        const pending = this.pending.get(id)
        const tokens = pending ? this.pendingReadTokens : this.savedReadTokens
        const key = pending ?? id
        if (!tokens.has(key)) tokens.set(key, Symbol('player-read-version'))
        return tokens.get(key)
    }
    #history
    historySource(id) {
        if (this.layoutVersion !== 5 || this.pending.has(id) || this.db.inTransaction) return
        this.#history ??= historyReader(this.db)
        return this.#history.bind(null, id, this.#sections.historyToken(id) ?? this.readCacheToken(id))
    }
    mailboxSource(id, history) {
        if (this.pending.has(id) || this.db.inTransaction) return
        return this.#sections.mailboxSource?.(id, history)
    }
    hasPlayer(id) {
        return !!this.playerExistence.get(id)
    }
    load(id) {
        if (this.#flight?.direct === id) this.#finishFlush()
        const pending = this.pending.get(id)
        if (pending) return { state: structuredClone(pending.state), revision: pending.revision }
        const row = this.playerById.get(id)
        if (!row) throw Error('Player not found')
        return { state: this.#decode(id, row), revision: row.revision }
    }
    #presenceSnapshot(id, draft, connection, staged, idleClock, calendar = false) {
        let admission = false
        if (calendar) {
            if (!draft.unchanged(calendarFields, true)) return
        } else {
            const changes = draft.changesWithin?.(presenceFields, admissionBranches)
            if (!changes) return
            admission = changes.has('combat')
            if (admission && staged) return
        }
        const input = {
            worldObjectAoi: readDraftField(draft.state, 'worldObjectAoi'),
            combatEnemyPresentations: readDraftField(draft.state, 'combatEnemyPresentations'),
        }
        if (calendar) {
            input.worldObjects = worldView(draft.state)
            for (const name of ['worldDailyCollectionClock', 'battlePass'])
                input[name] = readDraftField(draft.state, name)
        }
        if (admission) {
            if (connection.resident?.header !== draft.baseline?.header) return
            input.combat = {
                enemyActivations: readDraftField(draft.state.combat, 'enemyActivations'),
                nextEnemyGeneration: readDraftField(draft.state.combat, 'nextEnemyGeneration'),
            }
        }
        const snap = this.#sections.packPresence(id, draft.revision, input, draft.baseline, staged, idleClock, calendar)
        if (!snap) return
        const live = this.#journals.get(id)
        if (live?.revision === draft.revision) snap.journal = live.journal
        const state = admission
            ? this.#sections.sceneView(connection.resident.state, draft.baseline, snap)
            : this.#sections.presenceView(draft.source, snap.index, calendar)
        if (!state) return
        if (idleClock)
            state.home = { ...state.home, productionWork: snap.index.collections.get('home').value.head.productionWork }
        snap.index.session = forkAchievementSources(draft.state, {
            scope: connection.scope,
            values: connection.values,
            energy: connection.energy,
            resident: { header: snap.index.header, state },
        })
        return snap
    }
    #stageScene(id, owner, baseline, snap, prefix) {
        const session = snap.index?.session
        if (
            !owner?.resident ||
            !session?.observation ||
            owner.resident.header !== baseline?.header ||
            this.deferredFull(id)
        )
            return
        if (!session.resident) {
            const journal = this.#journals.get(id)?.journal
            if (
                !isDeepStrictEqual(session.values, owner.values) ||
                !isDeepStrictEqual(session.energy, owner.energy) ||
                (journal !== snap.journal &&
                    !(journal && snap.journal && sharesDamageJournal(journal, snap.journal)) &&
                    !isDeepStrictEqual(journal, snap.journal))
            )
                return
            const state = this.#sections.sceneView(owner.resident.state, baseline, snap)
            if (!state) return
            if (snap.changes.position.length || snap.changes.core.length) state.world = structuredClone(prefix.world)
            session.resident = { header: snap.index.header, state }
        }
        return forkAchievementSources(session, session.resident.state, true)
    }
    // Tests and replays compare every reused state with a real decode.
    static verifyAccepted = false
    #verifyAccepted(id, row, state) {
        const plain = (value) => JSON.parse(JSON.stringify(value))
        if (!isDeepStrictEqual(plain(state), plain(this.#decode(id, row, true, { local: true }))))
            throw Error('Accepted player state differs from its committed row')
    }
    #edit(id, query = false, managedRows = false, local = false) {
        this.#assertWritable(id)
        if (this.layoutVersion !== 5) return this.load(id)
        const pending = this.pending.get(id)
        if (pending && !query && !managedRows) return this.load(id)
        // Only COW transactions may borrow an online image. Mutable callers
        // (including related-player edits) still get their own decoded copy.
        const eligible = pending?.scene || pending?.beforeMove || pending?.movementOnly
        const owner = (!pending || eligible) && (local || query) && this.#connections.get(id)
        const index = owner && this.#sections.onlineIndex(id)
        const row = pending ?? index?.header ?? this.playerById.get(id)
        if (!row) throw Error('Player not found')
        const transaction = { revision: row.revision, managedRows, local }
        if (eligible && index?.revision === row.revision) transaction.baseline = index
        let source = pending?.state
        if (!source && index?.header === row && owner.resident?.header === row && owner.revision === row.revision) {
            transaction.baseline = index
            source = forkAchievementSources(owner, owner.resident.state, true)
        }
        // The state this connection just committed is the decoded row.
        if (!source && local && index?.header === row && (source = this.#acceptedRead(id, row))) {
            transaction.baseline = index
            owner.resident = { header: row, state: source }
        }
        if (!source) {
            source = this.#decode(id, row, query || local, transaction)
            if (local && index?.header === row && owner.revision === row.revision)
                owner.resident = { header: row, state: source }
        }
        if (query || local) Object.assign(transaction, queryDraft(source, managedRows, local), { source })
        else {
            transaction.state = pending ? copyWithTrackedRows(source) : source
            if (managedRows) {
                const world = manageWorld(transaction.state, copyDecoded),
                    pets = managePets(transaction.state, copyDecoded)
                transaction.projection = () => {
                    pets?.()
                    return world ? world() : transaction.state
                }
            }
        }
        forkAchievementSources(source, transaction.state, true)
        if (transaction.projection) {
            const project = transaction.projection
            transaction.projection = (runtime = false) =>
                forkAchievementSources(transaction.state, project(runtime), true)
        }
        return transaction
    }
    // Prepare a login on a private copy, outside any transaction, so that other
    // players can be served in between. Nothing is visible before commit, and
    // commit refuses once anyone else has touched the account.
    openEntry(id) {
        if (this.layoutVersion !== 5 || this.commitHook || this.db.inTransaction || this.#flight) return
        const pending = this.pending.get(id),
            draft = this.#edit(id, false, true)
        invalidateAchievementSources(draft.state)
        const current = () =>
            !this.commitHook &&
            this.pending.get(id) === pending &&
            (pending ?? this.playerById.get(id))?.revision === draft.revision
        let snap
        return {
            state: draft.state,
            current,
            prepare: () => {
                snap = this.#snapshot(id, draft.projection ? draft.projection() : draft.state, draft.revision)
                snap.index.requestSources = requestChangeSources(snap.changes)
            },
            // The caller has waited for the writer and does not yield any more.
            commit: (messageId, within) => {
                if (this.#flight || !snap || !current()) return false
                let written
                this.db
                    .transaction(() => {
                        within()
                        this.#sql.save(id, draft.revision, snap)
                        this.#sql.audit(id, pending?.logs, messageId)
                        written = performance.now()
                    })
                    .immediate()
                this.#blocked(written)
                this.#publish(id, draft.revision + 1, snap.journal, snap.index)
                this.pending.delete(id)
                this.savedReadTokens.delete(id)
                this.#flushed.delete(id)
                retainSnapshot(this.#flushed, id, draft.revision + 1, snap)
                return true
            },
        }
    }
    // Candidate filter only. Unknown locations stay eligible for the normal
    // scope check. No profile or connection is retained in the buckets.
    #maps = new Map()
    #members = new Map()
    #leaveMap(id) {
        if (!this.#maps.has(id)) return
        const old = this.#maps.get(id),
            members = this.#members.get(old)
        members.delete(id)
        if (!members.size) this.#members.delete(old)
        this.#maps.delete(id)
    }
    #locate(id, map) {
        if (this.#maps.get(id) === map && this.#maps.has(id)) return
        this.#leaveMap(id)
        this.#maps.set(id, map)
        if (!this.#members.has(map)) this.#members.set(map, new Set())
        this.#members.get(map).add(id)
    }
    *onlineOnMap(map) {
        // A direct worker commit may become visible during a routing read.
        const writing = this.#flight?.direct
        for (const bucket of [map, undefined]) {
            for (const id of this.#members.get(bucket) ?? []) if (id !== writing) yield id
        }
        if (this.#maps.has(writing)) yield writing
    }
    setOnline(id, online, token) {
        if (this.#flight?.direct === id) this.#finishFlush()
        if (this.layoutVersion === 5) {
            const current = this.#connections.get(id)
            const scope = online && token ? createHash('sha256').update(token).digest('hex') : undefined
            if (current?.scope !== scope) {
                const pending = this.pending.get(id)
                if (current && pending) {
                    delete pending.scene
                    delete pending.beforeMove
                    delete pending.moveAfter
                    delete pending.requestWrites
                    delete pending.beforeWrite
                    const state = (pending.state = { ...pending.state })
                    if (bossTrace(state.bossBattleTrace)) delete state.bossBattleTrace
                    if (state.combat && typeof state.combat === 'object' && !Array.isArray(state.combat)) {
                        const combat = (state.combat = forkCombatJournal(state.combat, true))
                        const ownsSummons = combat.summonSession === current.token
                        if (derivedEnergy(state, current)) {
                            delete combat.energyActorKey
                            delete combat.energySpecs
                        }
                        for (const key of Object.keys(combat))
                            if (
                                key !== 'breakDamageElements' &&
                                connectionField(key, combat[key], current.scope, ownsSummons)
                            )
                                delete combat[key]
                    }
                }
                this.savedReadTokens.delete(id)
                if (scope) this.#connections.set(id, { scope, token })
                else this.#connections.delete(id)
                // Warm one idle worker outside the login callback. Its SQLite
                // connection remains unopened until the first real batch.
                if (scope && !current && this.#connections.size === 1 && !this.#writer && !this.db.memory) {
                    setImmediate(() => {
                        if (!this.db.open || !this.#connections.size || this.#writer) return
                        try {
                            this.#writerThread()
                        } catch (error) {
                            console.warn('Player writer warmup: ' + error.message)
                        }
                    }).unref()
                }
            }
        }
        this.#sections.setOnline?.(id, online)
        if (this.layoutVersion === 5) {
            const pending = this.pending.get(id)
            if (online)
                this.#locate(id, pending ? pending.state.world?.map_id : indexedMap(this.#sections.onlineIndex(id)))
            else this.#leaveMap(id)
        }
        if (!online) this.#flushed.delete(id)
        if (!online) this.#requestInputs.delete(id)
    }
    #savedRow(id) {
        if (!this.db.inTransaction) {
            const row = this.#sections.onlineRow?.(id) ?? this.#flushed.get(id)
            if (row) return row
        }
        return this.playerById.get(id)
    }
    // A flush overtaken by newer edits: only the next save compares with this.
    #keepCommitted(id, state) {
        const owner = this.#connections.get(id),
            index = this.#online(id)
        if (owner && index && owner.revision === index.revision) owner.committed = { index, state }
    }
    // A completed flush without a newer edit leaves the accepted draft equal to
    // the saved row. Keep it as the next base, exactly as a flush overtaken by
    // an edit does, instead of decoding the whole save again. Revision, header
    // and connection must all still match; reconnects always decode.
    #retainAccepted(id, revision, state) {
        const owner = this.#connections.get(id)
        if (this.layoutVersion === 5 && owner?.revision === revision && !this.pending.has(id))
            owner.accepted = { revision, state }
    }
    #acceptedRead(id, row) {
        const owner = this.#connections.get(id),
            accepted = owner?.accepted
        if (!accepted || accepted.revision !== row.revision || owner.revision !== row.revision) return
        // Rebase it once on the committed collections, so that every reader
        // recognises untouched data by identity, as after a real decode.
        const index = this.#sections.onlineIndex(id)
        if (accepted.index !== index && index?.revision === row.revision) {
            if (!this.#adopted.has(accepted.state)) {
                accepted.state = forkAchievementSources(
                    accepted.state,
                    this.#sections.adopt(accepted.state, index),
                    true,
                )
                this.#adopted.add(accepted.state)
            }
            accepted.index = index
            if (Store.verifyAccepted) this.#verifyAccepted(id, row, accepted.state)
        }
        return forkAchievementSources(owner, accepted.state, true)
    }
    #sceneRead(id, row) {
        const owner = this.#connections.get(id)
        if (owner?.observation && owner.resident?.header === row && owner.revision === row.revision)
            return forkAchievementSources(owner, owner.resident.state, true)
    }
    // Trusted synchronous queries must not mutate this borrowed state. In-memory
    // movement/combat can be read without cloning or scheduling a database write.
    // A cacheKey opts a live owner into reusing an unchanged SQL snapshot;
    // time-dependent predicates must still execute on every read.
    read(id, fn, { cacheKey } = {}) {
        if (this.#flight?.direct === id) this.#finishFlush()
        const pending = this.pending.get(id)
        let state
        if (pending) {
            state = pending.state
            if (cacheKey) this.readSnapshots.delete(cacheKey)
        } else {
            const token = cacheKey ? this.readCacheToken(id) : undefined,
                snapshot = cacheKey ? this.readSnapshots.get(cacheKey) : undefined
            if (snapshot?.id === id && snapshot.token === token) state = snapshot.state
            else {
                const row = this.#savedRow(id)
                if (!row) throw Error('Player not found')
                // An online player's committed state is in memory already.
                state =
                    this.#sceneRead(id, row) ??
                    this.#acceptedRead(id, row) ??
                    this.#decode(id, row, true, cacheKey ? { sessionRead: true } : undefined)
                // Opt-in snapshots belong to their live owner, not a global
                // profile cache. Only trusted read-only callbacks may borrow them.
                if (cacheKey) this.readSnapshots.set(cacheKey, { id, token, state })
            }
        }
        const result = fn(state)
        if (result?.then) throw Error('Asynchronous player query is forbidden')
        return result
    }
    releaseReadSnapshot(cacheKey) {
        const snapshot = this.readSnapshots.get(cacheKey)
        if (snapshot && this.savedReadTokens.get(snapshot.id) === snapshot.token) this.#flushed.delete(snapshot.id)
        this.readSnapshots.delete(cacheKey)
    }
    // Synchronous trusted ranking projection: no profile cap, no global flush, no borrowed writes.
    // The caller's current draft overrides both SQL and its older pending image.
    cultRankSnapshot(project, current) {
        const reject = (ok, text) => {
            if (!ok) throw Object.assign(Error(text), { code: ErrorCode.GameConfig })
        }
        reject(
            typeof project === 'function' &&
                current &&
                Number.isSafeInteger(current.id) &&
                current.id > 0 &&
                current.state,
            'Invalid cultivation rank projection',
        )
        const rows = this.#sections.rankReader
            ? this.#sections.rankReader()
            : this.db
                  .prepare(
                      "SELECT account_id,json_type(state,'$.cultRankProgress') AS fact_type,json_quote(json_extract(state,'$.cultRankProgress')) AS facts FROM players ORDER BY account_id",
                  )
                  .all()
        const result = new Map()
        let found = false
        for (const row of rows) {
            const id = row.account_id
            if (id === current.id) found = true
            reject(Number.isSafeInteger(id) && id > 0, 'Invalid cultivation rank account')
            const value =
                id === current.id
                    ? current.state.cultRankProgress
                    : this.pending.has(id)
                      ? this.pending.get(id).state.cultRankProgress
                      : row.read
                        ? row.read()
                        : row.fact_type === null
                          ? undefined
                          : JSON.parse(row.facts)
            const projected = project(value, id)
            reject(!projected?.then, 'Asynchronous cultivation rank projection is forbidden')
            if (projected !== null && projected !== undefined) result.set(id, projected)
        }
        reject(found, 'Cultivation rank player unavailable')
        return result
    }
    recordFailure(id, messageId, status, at) {
        this.#finishFlush()
        this.log.run(id, messageId, status, at)
    }
    maxWorldChatRoom() {
        return this.db
            .prepare(
                `SELECT max(1,coalesce(max(room),1)) AS count FROM (
    SELECT ${this.layoutVersion === 5 ? 'chat_room' : "CAST(json_extract(state,'$.chatWorldRoom') AS INTEGER)"} AS room FROM players
    UNION ALL SELECT CAST(target_id AS INTEGER) FROM chat_messages WHERE chat_type=2
  ) WHERE room BETWEEN 1 AND 4294967295`,
            )
            .get().count
    }
    // The administrative audit is inserted inside the same durable transaction.
    // Never wrap transact in an outer SQL transaction: its pending-cache cleanup
    // must happen only after the actual commit has succeeded.
    withCommitHook(id, hook, operation) {
        if (this.commitHook) throw Error('Nested commit hook is forbidden')
        const scope = { id, hook, calls: 0 }
        this.commitHook = scope
        try {
            const result = operation()
            if (result?.then || scope.calls !== 1) throw Error('Expected one synchronous administrative commit')
            return result
        } finally {
            this.commitHook = undefined
        }
    }
    deferredFull(id) {
        return this.pending.size >= this.#pendingLimit && !this.pending.has(id)
    }
    requiresDrain(id, logDeferred = true) {
        const prior = this.pending.get(id)
        return !!(prior && (prior.retryRequired || (logDeferred && prior.logs?.length >= 256)))
    }
    waitingForCommit(id) {
        return !!this.#flight && (this.#flight.direct === id || !!this.#flight.commits?.has(id))
    }
    // Repository for commands whose complete write set consists of existing
    // keyed collection rows. Legacy/cross-account/membership commands select
    // transact before executing; a failed row command is never replayed there.
    requestReady(id, { defer = false, logDeferred = false } = {}) {
        return (
            this.layoutVersion === 5 &&
            this.#connections.has(id) &&
            !this.#flight &&
            !this.commitHook &&
            !this.db.inTransaction &&
            !this.#conflicts.has(id) &&
            (!defer || (!this.requiresDrain(id, logDeferred) && !this.deferredFull(id)))
        )
    }
    requestRevision(id) {
        return this.pending.has(id) ? undefined : this.#savedRow(id)?.revision
    }
    openRequest(owner, context = {}) {
        const id = Number(owner)
        if (!Number.isSafeInteger(id) || id < 1 || String(id) !== String(owner)) throw Error('Invalid request account')
        if (this.layoutVersion !== 5 || this.commitHook || this.db.inTransaction)
            throw Error('Row request requires an independent v5 transaction')
        if (!Number.isSafeInteger(context.messageId) || context.messageId < 0)
            throw Error('Missing request audit identity')
        if (this.#flight) return this.activeFlush.then(() => this.openRequest(owner, context))
        this.#assertWritable(id)
        // Pin the latest acknowledged prefix, but do not flush it separately:
        // its logs/rows join this command's one SQL transaction. A failed
        // command leaves the original deferred generation exactly as it was.
        const pending = this.pending.get(id),
            prefix = pending && !context.nativeDraft && this.#pendingSnapshot(id, pending),
            saved = this.#savedRow(id)
        if (!saved) throw Error('Player not found')
        const row = prefix
            ? {
                  state: prefix.index.header?.state ?? prefix.json ?? saved.state,
                  revision: pending.revision,
              }
            : saved
        const source = this.#sections.requestRows(
            id,
            row,
            prefix?.index,
            (state) => this.#restoreRuntime(id, row.revision, state, true, prefix?.index.session),
            context.nativeDraft || context.reuseScene
                ? (pending?.state ?? this.#sceneRead(id, saved))
                : context.acceptedState && !prefix
                  ? this.#acceptedRead(id, saved)
                  : undefined,
            !!context.nativeDraft,
        )
        return {
            owner: String(id),
            revision: row.revision,
            read: source.read,
            base: source.base,
            header: source.header,
            readonlyRuntime: source.readonlyRuntime,
            captureField: (path, value, state) => {
                const key = path.startsWith('combat.') ? path.slice(7) : null,
                    connection = this.#connections.get(id)
                if (!connection) return true
                if (path === 'bossBattleTrace' && bossTrace(value)) return false
                if (
                    key &&
                    !key.includes('.') &&
                    (connectionField(key, value, connection.scope, state.combat?.summonSession === connection.token) ||
                        (['energySpecs', 'energyActorKey'].includes(key) && derivedEnergy(state, connection)))
                )
                    return false
                return true
            },
            validate: source.validate,
            prepare: (changes, execution = context) => {
                if (changes.owner !== String(id) || changes.revision !== row.revision)
                    throw Error('Mismatched request row generation')
                if (execution.messageId !== context.messageId) throw Error('Mismatched request audit identity')
                const connection = this.#connections.get(id)
                const deferred =
                    execution.defer === true ||
                    (typeof execution.defer === 'function' && execution.defer(changes) === true)
                if (deferred && context.nativeDraft) {
                    if (!connection || typeof execution.runtimeState !== 'function')
                        throw Error('Deferred request requires a private runtime')
                    const runtime = execution.runtimeState(changes)
                    if (!runtime || runtime === source.base() || typeof runtime.then === 'function')
                        throw Error('Deferred runtime must be a private synchronous snapshot')
                    const validate = () => {
                        this.#assertWritable(id)
                        if (this.#flight || this.pending.get(id) !== pending)
                            throw Error('Request prefix changed before commit')
                        if (this.requiresDrain(id, execution.logDeferred) || this.deferredFull(id))
                            throw Object.assign(Error('Deferred request requires draining'), {
                                code: ErrorCode.SysBusy,
                            })
                    }
                    execution.prepareRuntime?.(runtime)
                    return {
                        commit: () => {
                            validate()
                            return false
                        },
                        publish: () => {
                            validate()
                            const logs = [
                                ...(pending?.logs ?? []),
                                ...(execution.logDeferred
                                    ? [{ messageId: context.messageId, createdAt: Date.now() }]
                                    : []),
                            ]
                            const requestSources = execution.observersComplete?.(changes)
                                ? []
                                : [
                                      ...new Set(
                                          changes.rows.map((edit) =>
                                              edit.source === '@state' ? edit.key : edit.source,
                                          ),
                                      ),
                                  ]
                            this.#enqueueDraft(
                                id,
                                {
                                    state: runtime,
                                    revision: row.revision,
                                    logs,
                                    requestSources,
                                    requestWrites: changes.rows,
                                },
                                !!execution.movementOnly?.(changes),
                            )
                        },
                    }
                }
                let image
                const runtimeImage = () => (image ??= execution.runtimeState(changes)),
                    runtimeChanged =
                        !!execution.captureRuntime?.() ||
                        (!!execution.runtimeState &&
                            changes.rows.some(
                                (edit) =>
                                    edit.source === '@state' &&
                                    [
                                        'combat',
                                        'combat.runtimeEpoch',
                                        'combat.energySpecs',
                                        'combat.energyActorKey',
                                    ].includes(edit.key),
                            )),
                    energy = runtimeChanged ? derivedEnergy(runtimeImage(), connection) : undefined
                let stored = changes.rows
                // The row journal describes gameplay. Strip the same proven
                // derived cache as #pack, including legacy SQL copies, so a
                // later restore cannot resurrect an invalidated specification.
                if (energy || changes.dirtyActors.length) {
                    const whole = stored.find((edit) => edit.source === '@state' && edit.key === 'combat')
                    if (whole?.after?.value) {
                        const value = { ...whole.after.value }
                        delete value.energySpecs
                        delete value.energyActorKey
                        stored = stored.map((edit) => (edit === whole ? { ...edit, after: { value } } : edit))
                    } else if (!whole) {
                        stored = stored.filter(
                            (edit) =>
                                !(
                                    edit.source === '@state' &&
                                    ['combat.energySpecs', 'combat.energyActorKey'].includes(edit.key)
                                ),
                        )
                        // Clearing them must not create a combat record that never existed.
                        if (source.base().combat)
                            stored = [
                                ...stored,
                                ...['energySpecs', 'energyActorKey'].map((key) => ({
                                    source: '@state',
                                    key: 'combat.' + key,
                                    after: { value: undefined },
                                })),
                            ]
                    }
                }
                let preparedSource = source,
                    preparedPrefix = prefix
                if (context.nativeDraft) {
                    preparedPrefix = pending && this.#pendingSnapshot(id, pending)
                    const preparedRow = preparedPrefix
                        ? {
                              state: preparedPrefix.index.header?.state ?? preparedPrefix.json ?? saved.state,
                              revision: row.revision,
                          }
                        : saved
                    preparedSource = this.#sections.requestRows(
                        id,
                        preparedRow,
                        preparedPrefix?.index,
                        undefined,
                        source.base(),
                    )
                    stored = stored.map((edit) => {
                        if (edit.source === '@state') return edit
                        const before = preparedSource.read(edit.source, edit.key)
                        if (!isDeepStrictEqual(before, edit.before))
                            throw Error('Request row changed before materialization')
                        return { ...edit, before }
                    })
                }
                const snap = preparedSource.prepare(stored, execution)
                snap.index.requestSources = execution.observersComplete?.(changes)
                    ? []
                    : requestChangeSources(snap.changes)
                mergeRequestPrefix(snap, preparedPrefix)
                if (connection) {
                    const previous = preparedPrefix?.index.session ?? connection
                    const session = forkAchievementSources(previous, {
                        ...previous,
                        resident: undefined,
                        observation: undefined,
                        ...(changes.dirtyActors.length ? { energy: undefined } : {}),
                    })
                    // Until all consumers use the common journal, legacy
                    // observers must not inherit an unproven clean baseline.
                    invalidateAchievementSources(session)
                    execution.prepareIndex?.(snap.index, session)
                    if (runtimeChanged) {
                        const state = runtimeImage(),
                            values = {},
                            battle = state.combat
                        if (bossTrace(state.bossBattleTrace)) values.bossBattleTrace = state.bossBattleTrace
                        for (const key of Object.keys(battle ?? {}))
                            if (
                                connectionField(
                                    key,
                                    battle[key],
                                    connection.scope,
                                    battle.summonSession === connection.token,
                                )
                            )
                                (values.combat ??= {})[key] = battle[key]
                        session.values = Object.keys(values).length ? sealSession(values) : undefined
                        session.energy = energy
                    }
                    if (execution.observation || execution.preserveObservation?.(changes)) {
                        session.observation = execution.observation ?? previous.observation
                        if (session.observation && execution.runtimeState)
                            session.resident = { header: snap.index.header, state: runtimeImage() }
                    }
                    snap.index.session = session
                }
                const journal = this.#journals.get(id)
                if (preparedPrefix) snap.journal = preparedPrefix.journal
                else if (journal?.revision === row.revision) snap.journal = journal.journal
                if (runtimeChanged && runtimeImage().combat?.runtimeEpoch !== source.base().combat?.runtimeEpoch) {
                    delete snap.journal
                    delete snap.index.journalEpoch
                }
                let runtime
                if (deferred) {
                    if (!connection || typeof execution.runtimeState !== 'function')
                        throw Error('Deferred row request requires an online private runtime')
                    if (this.requiresDrain(id, execution.logDeferred))
                        throw Object.assign(Error('Deferred row prefix requires draining'), { code: ErrorCode.SysBusy })
                    if (this.deferredFull(id))
                        throw Object.assign(Error('Deferred player queue full'), { code: ErrorCode.SysBusy })
                    runtime = runtimeImage()
                    if (!runtime || runtime === source.base() || typeof runtime.then === 'function')
                        throw Error('Deferred row runtime must be a private synchronous snapshot')
                }
                return {
                    commit: () => {
                        this.#assertWritable(id)
                        if (this.#flight || this.pending.get(id) !== pending)
                            throw Error('Request prefix changed before commit')
                        if (deferred) return false
                        if (execution.asyncCommit !== false && !this.db.memory && connection) {
                            const job = {
                                direct: id,
                                rows: [
                                    {
                                        id,
                                        revision: row.revision,
                                        logs: [
                                            ...(pending?.logs ?? []),
                                            { messageId: context.messageId, createdAt: Date.now() },
                                        ],
                                        ...snap,
                                    },
                                ],
                                accepted: execution.acceptedState?.(),
                                ...Promise.withResolvers(),
                            }
                            this.#sendFlush(job)
                            this.#flight = job
                            return job.promise.then(() => true)
                        }
                        let written
                        this.db
                            .transaction(() => {
                                this.#sql.save(id, row.revision, snap)
                                this.#sql.audit(id, pending?.logs, context.messageId)
                                written = performance.now()
                            })
                            .immediate()
                        this.#blocked(written)
                        return false
                    },
                    publish: (alreadyPublished) => {
                        if (alreadyPublished) return
                        if (deferred) {
                            const logs = [
                                ...(pending?.logs ?? []),
                                ...(execution.logDeferred
                                    ? [{ messageId: context.messageId, createdAt: Date.now() }]
                                    : []),
                            ]
                            this.#enqueue(id, {
                                state: runtime,
                                revision: row.revision,
                                logs,
                                scene: { ...snap, id, revision: row.revision, logs },
                            })
                            return
                        }
                        this.savedReadTokens.delete(id)
                        this.#flushed.delete(id)
                        this.pending.delete(id)
                        this.#publish(id, row.revision + 1, snap.journal, snap.index)
                        const accepted = execution.acceptedState?.()
                        if (accepted) this.#retainAccepted(id, row.revision + 1, accepted)
                    },
                }
            },
            invalidate: (error) => {
                this.#conflicts.set(id, error)
                this.savedReadTokens.delete(id)
                this.#flushed.delete(id)
                this.#sections.invalidate(id)
            },
        }
    }
    // Drafts borrow published data that a request is not expected to write. If
    // one does, its attempt is discarded whole, like any failed request, and
    // runs once more on a copy that borrows nothing. Without a listener, as in
    // tests, the write stays an error.
    transact(id, messageId, fn, options = {}) {
        try {
            return this.#transact(id, messageId, fn, options)
        } catch (error) {
            const { defer, skipUnchanged, fork, local, managedRows } = options
            if (!this.onBorrowedWrite || !isSealedWrite(error)) throw error
            if (this.commitHook || !(fork || local || managedRows || skipUnchanged)) throw error
            this.onBorrowedWrite(id, messageId, error)
            const { persistWhen, logDeferred, commitOwner, asyncCommit } = options
            return this.#transact(id, messageId, fn, {
                defer,
                fork: fork && ((base) => fork(structuredClone(base), true)),
                persistWhen,
                logDeferred,
                commitOwner,
                asyncCommit,
            })
        }
    }
    #transact(
        id,
        messageId,
        fn,
        {
            defer = false,
            fork,
            persistWhen,
            logDeferred = false,
            skipUnchanged = false,
            commitOwner,
            managedRows,
            movementOnly,
            achievementSources = false,
            local = false,
            asyncCommit = true,
            observation,
            requestSources,
            observersComplete,
            timedSave,
        } = {},
    ) {
        // Releasing a savepoint cannot acknowledge pending generations.
        // Related accounts must join this unit of work through editPlayer.
        if (this.layoutVersion === 5 && this.db.inTransaction) throw Error('Cannot start a nested player transaction')
        if (this.commitHook && (defer || skipUnchanged || this.commitHook.id !== id))
            throw Error('Administrative operation requires its target durable transaction')
        if (defer) {
            if (this.waitingForCommit(id)) this.#finishFlush()
            this.#assertWritable(id)
            // Do not run the next callback if saving its acknowledged prefix
            // fails. Retrying the callback could repeat RNG or external effects.
            if (this.requiresDrain(id, logDeferred)) {
                this.#drain(id)
            }
            if (this.deferredFull(id))
                throw Object.assign(Error('Deferred player queue full'), { code: ErrorCode.SysBusy })
            const pending = this.pending.get(id),
                row = pending ? null : this.#savedRow(id)
            if (!pending && !row) throw Error('Player not found')
            const base =
                    pending?.state ??
                    (movementOnly && fork ? this.#sceneRead(id, row) : undefined) ??
                    this.#acceptedRead(id, row) ??
                    this.#decode(id, row, true),
                revision = pending?.revision ?? row.revision
            const localDraft = local ? queryDraft(base, managedRows, true) : undefined
            const state = localDraft?.state ?? (fork ? fork(base) : structuredClone(base))
            if (localDraft) forkAchievementSources(base, state, true)
            if (!fork && achievementSources) forkAchievementSources(base, state, true)
            const finishSources = achievementSources
                ? localDraft
                    ? watchAchievementWrites(state, base, localDraft.borrowed, achievementSources)
                    : watchAchievementWrites(state)
                : undefined
            let result
            const inputs = requestSources ? new Set(requestSources) : undefined,
                finishInputs = inputs && recordRequestSources(state, inputs)
            try {
                result = fn(state, undefined, base)
            } finally {
                try {
                    finishSources?.()
                } finally {
                    finishInputs?.()
                }
            }
            if (result?.then) throw Error('Asynchronous player transaction is forbidden')
            if (persistWhen?.(state, base)) {
                // A durable edge was discovered after the synchronous handler.
                // Keep its private draft off the published generation. Finish
                // it before waking queued readers; never rerun the handler.
                const commit = () => {
                    const previousLogs = this.pending.get(id)?.logs ?? []
                    let written
                    const committed = this.db
                        .transaction(() => {
                            const snap = this.#snapshot(
                                id,
                                localDraft ? localDraft.projection() : state,
                                pending?.revision ?? revision,
                            )
                            this.#sql.save(id, pending?.revision ?? revision, snap)
                            this.#sql.audit(id, previousLogs, messageId)
                            written = performance.now()
                            return snap
                        })
                        .immediate()
                    this.#blocked(written)
                    this.pending.delete(id)
                    this.savedReadTokens.delete(id)
                    this.#flushed.delete(id)
                    if (committed && !this.db.inTransaction) {
                        const next = (pending?.revision ?? revision) + 1
                        this.#publish(id, next, committed.journal, committed.index)
                        retainSnapshot(this.#flushed, id, next, committed)
                        if (!localDraft) this.#retainAccepted(id, next, state)
                    }
                }
                if (commitOwner && this.#flight && this.layoutVersion === 5) {
                    const ticket = Promise.withResolvers()
                    const commits = (this.#flight.commits ??= new Map())
                    commits.set(id, () => {
                        try {
                            if (!commitOwner())
                                throw Object.assign(Error('Player connection replaced before commit'), {
                                    code: ErrorCode.PlayerNotOnline,
                                })
                            commit()
                            ticket.resolve(result)
                        } catch (error) {
                            ticket.reject(error)
                        }
                    })
                    return ticket.promise
                }
                if (
                    commitOwner &&
                    !this.#flight &&
                    this.layoutVersion === 5 &&
                    !this.db.memory &&
                    this.#connections.has(id)
                ) {
                    // Same contract as an ordinary background commit: the
                    // draft stays private, the acknowledged prefix stays
                    // pending, and the reply waits for the writer's commit.
                    if (!commitOwner())
                        throw Object.assign(Error('Player connection replaced before commit'), {
                            code: ErrorCode.PlayerNotOnline,
                        })
                    const saved = pending?.revision ?? revision,
                        logs = [...(pending?.logs ?? []), { messageId, createdAt: Date.now() }],
                        snap = this.#snapshot(id, localDraft ? localDraft.projection() : state, saved),
                        job = { direct: id, rows: [{ id, revision: saved, logs, ...snap }], ...Promise.withResolvers() }
                    if (!localDraft) job.accepted = state
                    this.#sendFlush(job)
                    this.#flight = job
                    return job.promise.then(() => result)
                }
                this.#finishFlush()
                commit()
            } else {
                const previousLogs = pending?.logs ?? []
                const logs = logDeferred ? [...previousLogs, { messageId, createdAt: Date.now() }] : previousLogs
                const saved = localDraft ? forkAchievementSources(state, localDraft.projection(true), true) : state
                const draft = { state: saved, revision, ...(logs.length ? { logs } : {}) }
                if (inputs) draft.requestSources = observersComplete?.() ? [] : [...inputs]
                // A mixed generation can never become position-only just
                // because the final packet happened to be movement.
                this.#enqueueDraft(id, draft, !!movementOnly?.(state, base))
            }
            return result
        }
        this.#finishFlush()
        const related = new Map(),
            published = new Map()
        // The reply waits either way. On the writer only this player waits for
        // the disk; a commit on this thread would hold up every client.
        const background =
            asyncCommit &&
            commitOwner &&
            this.layoutVersion === 5 &&
            !this.db.memory &&
            !this.commitHook &&
            this.#connections.has(id)
        const tracked = background || (timedSave && local && !this.commitHook)
        if (tracked) this.#totalChanges ??= this.db.prepare('SELECT total_changes()').pluck()
        if (tracked && this.requiresDrain(id)) this.#drain(id)
        let unchanged = false,
            prepared,
            staged,
            cleanIndex,
            checkedState,
            committed,
            accepted,
            waiting,
            written
        const result = this.db
            .transaction(() => {
                const writes = tracked && this.#totalChanges.get()
                const primary = this.#edit(id, skipUnchanged, managedRows, local)
                const { state } = primary
                if (!achievementSources) invalidateAchievementSources(state)
                const previous = skipUnchanged && !primary.unchanged ? JSON.stringify(state) : null
                // Rare social operations may update another account. Borrow no
                // live pending state, and publish neither account before the
                // caller finishes encoding every response/notification.
                const editPlayer = (peer) => {
                    if (!Number.isSafeInteger(peer) || peer < 1 || peer > 0xffffffff)
                        throw Error('Invalid related player')
                    if (peer === id) return state
                    if (!related.has(peer)) {
                        const draft = this.#edit(peer)
                        // A peer is outside the primary request's write barriers.
                        // Its next observation must establish a new full baseline.
                        invalidateAchievementSources(draft.state)
                        related.set(peer, draft)
                    }
                    return related.get(peer).state
                }
                const owner = observation && this.#connections.get(id)
                const prior = this.pending.get(id)
                let prefix = prior?.scene
                if (owner && primary.baseline && (prior?.beforeMove || prior?.movementOnly))
                    prefix = this.#sections.packMovement(id, primary.revision, prior.state.world, prior.beforeMove)
                const stamp = prior
                    ? prefix && (prior.movementOnly ? owner?.observation : prefix.index.session?.observation)
                    : owner?.observation
                const observed =
                    !!owner && owner.revision === primary.revision && observation.reuse(stamp, primary.source)
                const finishSources =
                    achievementSources && !observed
                        ? watchAchievementWrites(state, primary.source, primary.borrowed, achievementSources)
                        : undefined
                let result
                try {
                    result = fn(state, {
                        editPlayer,
                        observed,
                        // Only a private draft leaves its source untouched.
                        source: primary.unchanged ? primary.source : undefined,
                    })
                } finally {
                    finishSources?.()
                }
                if (result?.then) throw Error('Asynchronous player transaction is forbidden')
                // Opt-in queries still run every observer and encode all wire
                // output. Only a truly unchanged private draft can avoid the
                // player write and success log. Related-account edits remain
                // conservatively durable even when the main draft is equal.
                if (
                    skipUnchanged &&
                    !(observed && observation.idleClock) &&
                    related.size === 0 &&
                    (primary.unchanged ? primary.unchanged() : JSON.stringify(state) === previous)
                ) {
                    unchanged = true
                    cleanIndex = primary.baseline
                    if (achievementSources) checkedState = state
                    return result
                }
                // Nothing here needs the disk before the reply: the timed save
                // stores it together with the fight it was counted from.
                // A fight that is already waiting for that save takes these
                // fields along even without a writer thread.
                const more = tracked && timedSave?.(state)
                if (
                    (background || (more && prior)) &&
                    local &&
                    related.size === 0 &&
                    !(observed && observation.idleClock) &&
                    !state.sharedTeamRun &&
                    !this.deferredFull(id) &&
                    this.#totalChanges.get() === writes &&
                    onlyProgress(primary, more)
                ) {
                    // The comparison mode checks these requests like any other.
                    if (CombatLayout.verifyCarried && !this.#fieldSnapshot(id, primary))
                        this.#snapshot(id, primary.projection(), primary.revision, primary.baseline)
                    waiting = primary
                    return result
                }
                const ids = [id, ...related.keys()]
                for (const peer of related.size ? ids.slice().sort((a, b) => a - b) : ids) {
                    const draft = peer === id ? primary : related.get(peer)
                    const clock = observed && peer === id ? observation.idleClock : undefined
                    // Observers have already run. A first AOI/calendar change
                    // can also use domain codecs after the private draft proves
                    // every other domain unchanged; a prior observation is not
                    // a prerequisite for this persistence-only optimization.
                    let snap =
                        owner &&
                        !related.size &&
                        primary.baseline &&
                        primary.unchanged &&
                        this.#presenceSnapshot(peer, draft, owner, prefix, clock, !!observation.calendar)
                    let next
                    if (!snap && peer === id && local && !observation && !related.size) {
                        snap = this.#fieldSnapshot(id, draft)
                        next = snap && this.#savedStates.get(snap.index)
                    }
                    if (!snap) {
                        if (clock) draft.state.home.productionWork.settledAt = clock
                        snap = this.#snapshot(
                            peer,
                            draft.projection ? draft.projection() : draft.state,
                            draft.revision,
                            draft.baseline,
                        )
                    }
                    if (snap.index)
                        snap.index.requestSources =
                            peer === id && observersComplete?.() ? [] : requestChangeSources(snap.changes)
                    if (
                        owner &&
                        !related.size &&
                        primary.baseline &&
                        snap.index?.session &&
                        observation.clean(snap, primary.baseline, prefix)
                    )
                        snap.index.session.observation = observation.key
                    // Direct SQL (including sequence allocation) and peer edits
                    // must commit with the handler on this same connection.
                    if (background && !related.size && !state.sharedTeamRun && this.#totalChanges.get() === writes) {
                        const logs = [...(this.pending.get(id)?.logs ?? []), { messageId, createdAt: Date.now() }]
                        prepared = { id, revision: draft.revision, logs, ...snap }
                        if (local) accepted = next ?? draft.projection?.(true)
                        if (!observation?.calendar)
                            staged = this.#stageScene(id, owner, primary.baseline, prepared, prior?.state)
                        return result
                    }
                    this.#sql.save(peer, draft.revision, snap)
                    published.set(peer, [draft.revision + 1, snap.journal, snap.index])
                    if (local && peer === id) accepted = next ?? draft.projection?.(true)
                    if (!related.size && !this.commitHook) committed = snap
                }
                for (const peer of ids) this.#sql.audit(peer, this.pending.get(peer)?.logs, messageId)
                if (this.commitHook) {
                    if (++this.commitHook.calls !== 1) throw Error('Multiple administrative commits are forbidden')
                    this.commitHook.hook(result)
                }
                written = performance.now()
                return result
            })
            [background ? 'deferred' : 'immediate']()
        this.#blocked(written)
        if (waiting) {
            if (commitOwner && !commitOwner())
                throw Object.assign(Error('Player connection replaced before commit'), {
                    code: ErrorCode.PlayerNotOnline,
                })
            const draft = {
                state: waiting.projection(true),
                revision: waiting.revision,
                logs: [...(this.pending.get(id)?.logs ?? []), { messageId, createdAt: Date.now() }],
            }
            if (observersComplete?.()) draft.requestSources = []
            this.#enqueueDraft(id, draft, false)
            return result
        }
        if (prepared) {
            if (!commitOwner())
                throw Object.assign(Error('Player connection replaced before commit'), {
                    code: ErrorCode.PlayerNotOnline,
                })
            if (staged) {
                this.#enqueue(id, { state: staged, revision: prepared.revision, logs: prepared.logs, scene: prepared })
                return result
            }
            // The private generation is never visible through pending. Keep the
            // original pending prefix intact until the worker commits both.
            const job = { direct: id, rows: [prepared], accepted, ...Promise.withResolvers() }
            this.#sendFlush(job)
            this.#flight = job
            return job.promise.then(() => result)
        }
        // Read-only transactions can seed the same immutable index as load().
        // Never publish from a savepoint or overwrite a pending generation.
        if (cleanIndex && !this.db.inTransaction) this.#sections.publish(id, cleanIndex.revision, cleanIndex)
        if (checkedState && !this.db.inTransaction) {
            const pending = this.pending.get(id)
            const connection = this.#connections.get(id)
            if (pending) forkAchievementSources(checkedState, pending.state, true)
            else if (connection) forkAchievementSources(checkedState, connection)
        }
        if (!this.db.inTransaction) for (const [peer, detail] of published) this.#publish(peer, ...detail)
        if (!unchanged)
            for (const peer of [id, ...related.keys()]) {
                this.pending.delete(peer)
                this.savedReadTokens.delete(peer)
                this.#flushed.delete(peer)
            }
        if (committed && !this.db.inTransaction) {
            retainSnapshot(this.#flushed, id, published.get(id)[0], committed)
            if (accepted) this.#retainAccepted(id, published.get(id)[0], accepted)
        }
        return result
    }
    #enqueueDraft(id, draft, movementOnly) {
        const pending = this.pending.get(id)
        // Standard movement already has its compact native representation.
        // Seed those fields only if a later command adds other domains.
        if (draft.requestWrites && movementOnly && (!pending || pending.movementOnly)) delete draft.requestWrites
        if (draft.requestWrites) {
            const rows = draft.requestWrites
            if (pending && !pending.requestWrites && !pending.scene && !pending.beforeMove && !pending.movementOnly)
                delete draft.requestWrites
            else {
                const writes = new Map(pending?.requestWrites)
                for (const row of rows) {
                    let keys = writes.get(row.source)
                    if (!keys) writes.set(row.source, (keys = new Set()))
                    else if (keys === pending?.requestWrites?.get(row.source))
                        writes.set(row.source, (keys = new Set(keys)))
                    keys.add(row.key)
                }
                if (pending?.movementOnly && !pending.requestWrites) {
                    const keys = new Set(writes.get('@state'))
                    for (const key of movementPaths) keys.add(key)
                    writes.set('@state', keys)
                }
                draft.requestWrites = writes
                draft.beforeWrite = pending?.beforeWrite ?? pending?.scene ?? pending?.beforeMove
            }
        } else if (movementOnly && !this.#flight && pending?.requestWrites) {
            // A pure move must carry the already accepted row journal. Dropping
            // it forces a full projection at the next flush. In-flight prefixes
            // keep the existing conservative fallback until their revision lands.
            let writes = pending.requestWrites
            const previous = writes.get('@state')
            if (!movementPaths.every((key) => previous?.has(key))) {
                writes = new Map(writes)
                writes.set('@state', new Set([...(previous ?? []), ...movementPaths]))
            }
            draft.requestWrites = writes
            draft.beforeWrite = pending.beforeWrite
        }
        if (this.layoutVersion === 5 && movementOnly) {
            if (!pending || pending.movementOnly) draft.movementOnly = true
            else if (pending.moveAfter) draft.moveAfter = pending.moveAfter
            else if (pending.scene || pending.beforeMove) {
                if (this.#flight) draft.moveAfter = this.readCacheToken(id)
                else draft.beforeMove = pending.scene ?? pending.beforeMove
            }
        }
        if (movementOnly && draft.requestSources === undefined) draft.requestSources = movementPaths
        this.#enqueue(id, draft)
    }
    #enqueue(id, draft) {
        this.#markRequestSources(
            id,
            draft.scene?.index?.requestSources ?? draft.requestSources ?? (draft.movementOnly ? ['world.pos'] : ['*']),
        )
        const first = !this.pending.has(id)
        this.pending.set(id, draft)
        if (this.#maps.has(id)) this.#locate(id, draft.state.world?.map_id)
        if (!first) return
        this.#flushed.delete(id)
        if (this.pending.size * 2 >= this.#pendingLimit && !this.#flight && !this.#scheduled) {
            this.#scheduled = true
            queueMicrotask(() => {
                this.#scheduled = false
                if (this.db.open && this.pending.size * 2 >= this.#pendingLimit) this.#flushTick()
            })
        }
    }
    nextSequence(name, max = 0xffffffff) {
        if (!this.db.inTransaction) throw Error('Sequence allocation requires a transaction')
        this.db.prepare('INSERT OR IGNORE INTO sequences(name,value) VALUES(?,0)').run(name)
        const row = this.db
            .prepare('UPDATE sequences SET value=value+1 WHERE name=? AND value<? RETURNING value')
            .get(name, max)
        if (!row) throw Error('Sequence exhausted')
        return row.value
    }
    #basicBatch
    // Only trusted synchronous profile readers may borrow pending fields.
    readBasics(ids, project) {
        const values = new Map(),
            saved = []
        for (const id of ids) {
            const current = this.pending.get(id)
            if (current) values.set(id, current.state.player?.basic_info)
            else saved.push(id)
        }
        if (saved.length) {
            this.#basicBatch ??= this.db.prepare(
                `SELECT account_id,state,${profileColumns} FROM players WHERE account_id IN (SELECT value FROM json_each(?))`,
            )
            for (const row of this.#basicBatch.all(JSON.stringify(saved))) values.set(row.account_id, coreBasic(row))
        }
        for (const id of ids) if (values.has(id)) project(values.get(id), id)
    }
    publicProfiles(excludeId, limit = 20) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid profile limit')

        return this.db
            .prepare(
                `SELECT state${this.layoutVersion === 5 ? ',' + profileColumns : ''} FROM players WHERE account_id<>? ORDER BY updated_at DESC,account_id LIMIT ?`,
            )
            .all(excludeId, limit)
            .map((row) => {
                if (this.layoutVersion === 5) return coreProfile(row)
                const state = JSON.parse(row.state),
                    basic = state.player.basic_info
                return publicProfile(basic)
            })
    }
    appendChat(sender, type, target, map, payload) {
        if (!this.db.inTransaction) throw Error('Chat insertion requires a transaction')
        const id = Number(
            this.db
                .prepare('INSERT INTO chat_messages(sender_id,chat_type,target_id,scope_map,payload) VALUES(?,?,?,?,?)')
                .run(sender, type, String(target), map, JSON.stringify(payload)).lastInsertRowid,
        )
        if (id > 0xffffffff) throw Error('Chat sequence exhausted')
        return { ...payload, order: id }
    }
    chatHistory(account, peer, limit = 100) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid history limit')
        return this.db
            .prepare(
                'SELECT id,payload FROM chat_messages WHERE chat_type=0 AND ((sender_id=? AND target_id=?) OR (sender_id=? AND target_id=?)) ORDER BY id DESC LIMIT ?',
            )
            .all(account, String(peer), peer, String(account), limit)
            .reverse()
            .map((row) => ({ ...JSON.parse(row.payload), order: row.id }))
    }
    chatPeers(account) {
        return this.db
            .prepare(
                'SELECT DISTINCT CASE WHEN sender_id=? THEN CAST(target_id AS INTEGER) ELSE sender_id END AS peer FROM chat_messages WHERE chat_type=0 AND (sender_id=? OR target_id=?) ORDER BY peer LIMIT 50',
            )
            .all(account, account, String(account))
            .map((row) => row.peer)
    }
    chatUnread(account, peer, readOrder) {
        return this.db
            .prepare(
                'SELECT count(*) AS n FROM chat_messages WHERE chat_type=0 AND sender_id=? AND target_id=? AND id>?',
            )
            .get(peer, String(account), readOrder).n
    }
    // Only one batch may be outstanding. Keep the live drafts readable;
    // subsequent deferred requests fork them without waiting for SQLite.
    #writer
    // Running totals for the slow request log: saves the writer finished, their
    // time there, and the time this thread itself spent waiting for the disk.
    saves = { count: 0, writing: 0, blocked: 0 }
    #flight
    #sequence = 0
    #failureOrder = 0
    #retryTurn = false
    get activeFlush() {
        return this.#flight?.promise
    }
    // Resume and re-check ownership in the same turn as the synchronous edit.
    // Failed batches retain their drafts; the normal revision checks still apply.
    async afterFlush(operation) {
        if (this.layoutVersion === 5) while (this.#flight) await this.#flight.promise.catch(() => {})
        return operation()
    }
    // Local diagnostic only. Never serialize the active batch a second time
    // in normal operation or traverse a live draft to estimate its size.
    storageStats() {
        const rows = this.#flight?.rows ?? []
        let changedRows = 0,
            auditRows = 0
        for (const { changes, logs } of rows) {
            // One logical player row and one commit receipt per account.
            changedRows +=
                2 +
                (this.layoutVersion === 5
                    ? changes.rows.length + changes.collections.length
                    : Object.keys(changes).length)
            auditRows += logs.length
        }
        const histories = []
        let offlineEntries = 0
        for (const [id, { journal, epoch, revision }] of this.#journals) {
            const entries = journalCount(journal),
                online = this.#sections.isOnline?.(id) ?? false
            if (!online) offlineEntries += entries
            histories.push({ id, epoch, revision, entries, online })
        }
        return {
            cache: this.#sections.cacheStats?.(),
            pendingAccounts: this.pending.size,
            pendingLimit: this.layoutVersion === 5 ? this.#pendingLimit : null,
            preparationFailures: Array.from(this.pending)
                .filter(([, p]) => p.prepareFailed)
                .map(([id]) => id),
            frozenAccounts: [...this.#conflicts.keys()],
            constraintFailures: Array.from(this.pending)
                .filter(([, p]) => p.constraintOrder)
                .map(([id]) => id),
            committedJournals: { histories, offlineEntries },
            inFlight: {
                preparing: this.#flight?.queue?.length ?? 0,
                accounts: rows.length,
                changedRows,
                auditRows,
                serializedBytes: rows.length ? serialize(writerRows(rows)).byteLength : 0,
            },
        }
    }
    flushDeferred() {
        if (this.#flight) return this.#flight.promise
        if (this.db.memory || !this.pending.size) {
            this.flushPending()
            return Promise.resolve()
        }
        if (this.db.inTransaction) throw Error('Cannot schedule a nested player flush')
        // Pin this generation before yielding. A later edit or reconnect
        // must not change its payload, audit prefix or connection scope.
        let queue = [],
            isolated
        for (const [id, draft] of this.pending) {
            if (this.#conflicts.has(id)) continue
            const row = {
                id,
                state: draft.state,
                scene: draft.scene,
                beforeMove: draft.beforeMove,
                movementOnly: draft.movementOnly,
                revision: draft.revision,
                logs: draft.logs ?? [],
                token: this.readCacheToken(id),
                connection: this.#connections.get(id) ?? null,
            }
            if (!draft.constraintOrder) queue.push(row)
            else if (!isolated || draft.constraintOrder < this.pending.get(isolated.id).constraintOrder) isolated = row
        }
        // Each retry is a new atomic batch. Alternate healthy work with
        // the oldest constrained owner so neither can starve the other.
        if (isolated && (!queue.length || this.#retryTurn)) queue = [isolated]
        this.#retryTurn = !!isolated && queue[0] !== isolated
        if (!queue.length) return Promise.reject(this.#conflicts.get(this.pending.keys().next().value))
        const job = { queue: queue.reverse(), rows: [], ...Promise.withResolvers() }
        this.#flight = job
        this.#prepare(job, this.layoutVersion !== 5 || queue.length === 1)
        return job.promise
    }
    #prepare(job, synchronous) {
        const { queue, rows } = job
        const deadline = synchronous ? Infinity : performance.now() + 3
        try {
            for (let i = 0; queue.length; i++) {
                if (!synchronous && i && (i >= 4 || performance.now() >= deadline)) {
                    job.resume = setImmediate(() => this.#prepare(job, false))
                    return
                }
                const draft = queue.pop()
                const { id, revision, logs, token, connection } = draft
                try {
                    rows.push({
                        id,
                        revision,
                        logs,
                        token,
                        ...this.#waiting(id, draft, connection),
                    })
                } catch (error) {
                    const current = this.pending.get(id)
                    if (this.layoutVersion !== 5 || !current) throw error
                    current.retryRequired = true
                    if (!current.prepareFailed) {
                        current.prepareFailed = true
                        throw error
                    }
                    job.failure ??= error
                }
            }
            if (!rows.length) throw job.failure
            delete job.queue
            this.#sendFlush(job)
        } catch (error) {
            if (this.layoutVersion !== 5) {
                this.#flight = undefined
                throw error
            }
            this.#completeFlush(job, error)
        }
    }
    #writerThread() {
        if (!this.#writer) {
            const writer = new Worker(new URL('./store-writer.js', import.meta.url), {
                workerData: path.resolve(this.db.name),
                execArgv: [],
            })
            this.#writer = writer
            writer.on('message', ({ seq, error }) => {
                if (this.#flight?.seq === seq) this.#finishFlush(error)
            })
            writer.on('error', (error) => console.warn('Player writer: ' + error.message))
            writer.on('exit', () => {
                if (this.#writer !== writer) return
                this.#writer = undefined
                const job = this.#flight
                if (!job?.status) return
                // A lost acknowledgement must match this exact batch, not just a revision.
                if (!Atomics.load(job.status, 0)) {
                    let committed = false
                    try {
                        committed = batchCommitted(this.db, job.rows, job.batchId, this.layoutVersion === 5, job.direct)
                    } catch (error) {
                        console.warn('Player batch verification: ' + error.message)
                    }
                    Atomics.store(job.status, 0, committed ? 1 : -1)
                }
                this.#finishFlush('Player writer exited')
            })
            writer.unref()
        }
        return this.#writer
    }
    #sendFlush(job) {
        const status = new Int32Array(new SharedArrayBuffer(12))
        const writer = this.#writerThread()
        const seq = ++this.#sequence,
            batchId = randomUUID()
        writer.postMessage({ batchId, rows: writerRows(job.rows), direct: job.direct, status, seq })
        writer.ref()
        Object.assign(job, { batchId, status, seq })
    }
    // Synchronous commits and shutdown must see the previous batch outcome
    // before they read revisions or append logs. No SQLite lock may be held here.
    #finishFlush(error) {
        const job = this.#flight
        if (!job) return
        if (job.commits && this.db.inTransaction) throw Error('Cannot finish queued commits inside a transaction')
        if (job.queue) {
            if (this.db.inTransaction) throw Error('Cannot wait for a player flush inside a transaction')
            clearImmediate(job.resume)
            this.#prepare(job, true)
            if (this.#flight !== job) return
        }
        if (!Atomics.load(job.status, 0)) {
            if (this.db.inTransaction) throw Error('Cannot wait for a player flush inside a transaction')
            const since = performance.now()
            if (Atomics.wait(job.status, 0, 0, 10000) === 'timed-out') throw Error('Player flush did not finish')
            this.#blocked(since)
        }
        this.#writer?.unref()
        this.#completeFlush(job, error)
    }
    #blocked(since) {
        if (since !== undefined) this.saves.blocked += performance.now() - since
    }
    #completeFlush(job, error) {
        this.#flight = undefined
        if (job.status) {
            const ms = Atomics.load(job.status, 2) / 1000
            this.saves.count++
            this.saves.writing += ms
            this.onSaved?.(ms, job.rows.length)
        }
        const failure = job.status ? this.#acknowledge(job, error) : error
        if (job.commits) for (const commit of job.commits.values()) commit()
        if (failure) job.reject(failure)
        else job.resolve()
    }
    #acknowledge(job, error) {
        if (Atomics.load(job.status, 0) !== 1) {
            const failed = job.rows[Atomics.load(job.status, 1) - 1]
            if (!job.direct && failed && this.pending.has(failed.id))
                this.pending.get(failed.id).constraintOrder = ++this.#failureOrder
            for (const { id } of job.rows) {
                const pending = this.pending.get(id)
                if (!job.direct && pending) pending.retryRequired = true
            }
            try {
                this.#checkRevisions(job.rows)
            } catch (e) {
                console.warn('Player revision check failed: ' + e.message)
            }
            return Error(error || 'Deferred player write failed')
        }
        if (job.direct) this.#flushed.delete(job.direct)
        else this.#flushed.clear()
        for (const row of job.rows) {
            const { id, revision, logs, token, journal, index } = row
            const pending = this.pending.get(id)
            const newer = !job.direct && pending && this.readCacheToken(id) !== token
            const stored = !job.direct && this.#savedStates.get(index)
            this.#publish(id, revision + 1, journal, index, newer ? pending : undefined, !!job.direct)
            if (newer && stored) this.#keepCommitted(id, stored)
            this.savedReadTokens.delete(id)
            if (job.direct) {
                this.pending.delete(id)
                retainSnapshot(this.#flushed, id, revision + 1, row)
                if (job.accepted) this.#retainAccepted(id, revision + 1, job.accepted)
                continue
            }
            if (!pending) continue
            pending.revision = revision + 1
            if (newer && pending.moveAfter === token) {
                delete pending.moveAfter
                pending.movementOnly = true
            }
            if (!newer) {
                this.pending.delete(id)
                retainSnapshot(this.#flushed, id, revision + 1, row)
                this.#retainAccepted(id, revision + 1, stored || pending.state)
            } else if (logs.length && pending.logs) {
                const saved = new Set(logs)
                pending.logs = pending.logs.filter((entry) => !saved.has(entry))
            }
        }
    }
    flushPending() {
        return this.#drain()
    }
    #drain(account) {
        if (this.db.inTransaction && this.pending.size) throw Error('Cannot flush pending players inside a transaction')
        if (this.#flight) {
            this.#finishFlush()
            if (!this.pending.size) return
        }
        if (!this.pending.size) return this.#flushed.clear()
        if (account !== undefined && !this.pending.has(account)) return
        const queued = account === undefined ? this.pending : [[account, this.pending.get(account)]]
        const flushed = new Map(),
            published = new Map()
        let written
        this.db
            .transaction(() => {
                const ordered =
                    account === undefined && this.pending.size > 1 ? [...queued].sort(([a], [b]) => a - b) : queued
                for (const [id, draft] of ordered) {
                    const revision = draft.revision
                    const snap = this.#waiting(id, draft)
                    this.#sql.save(id, revision, snap)
                    retainSnapshot(flushed, id, revision + 1, snap)
                    published.set(id, [revision + 1, snap.journal, snap.index])
                }
                for (const [id, { logs }] of queued) this.#sql.audit(id, logs)
                written = performance.now()
            })
            .immediate()
        this.#blocked(written)
        this.#flushed = flushed
        for (const [id, detail] of published) {
            const state = this.#savedStates.get(detail[2]) ?? this.pending.get(id).state
            this.#publish(id, detail[0], detail[1], detail[2], undefined, false)
            this.savedReadTokens.delete(id)
            this.pending.delete(id)
            this.#retainAccepted(id, detail[0], state)
        }
    }
    // Called after the server has stopped all request and timer producers.
    // The active batch may cover only a prefix of the pending generations.
    async closeAsync() {
        clearInterval(this.flushTimer)
        while (this.#flight || this.pending.size) await this.flushDeferred()
        const writer = this.#writer
        if (writer && writer.threadId !== -1) {
            writer.ref()
            try {
                const status = this.#shutdownWriter()
                await Atomics.waitAsync(status, 0, 0, 5000).value
                if (Atomics.load(status, 0) !== 1) throw Error('Player writer did not close')
                await writer.terminate()
            } finally {
                writer.unref()
            }
        }
        this.#release()
    }
    #shutdownWriter() {
        const status = new Int32Array(new SharedArrayBuffer(4))
        this.#writer.postMessage({ shutdown: true, status })
        return status
    }
    close() {
        clearInterval(this.flushTimer)
        this.flushPending()
        // Windows must release the worker's SQLite handle before the caller
        // can replace a closed file or release the server ownership lock.
        if (this.#writer && this.#writer.threadId !== -1) {
            const status = this.#shutdownWriter()
            Atomics.wait(status, 0, 0, 5000)
            if (Atomics.load(status, 0) !== 1) throw Error('Player writer did not close')
        }
        this.#release()
    }
    #release() {
        this.#flushed.clear()
        this.readSnapshots = new WeakMap()
        this.#journals.clear()
        this.#connections.clear()
        this.#maps.clear()
        this.#members.clear()
        this.#sections.clear?.()
        this.#writer?.terminate()
        this.#writer = undefined
        if (this.#wal) {
            // Fold the log back so a stopped server leaves one portable file.
            // Another reader only postpones this; the log itself stays valid.
            try {
                this.db.pragma('journal_mode = DELETE')
            } catch (error) {
                console.warn('Database log retained: ' + error.message)
            }
        }
        this.db.close()
        this.#lock?.close()
    }
}
