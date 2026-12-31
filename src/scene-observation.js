import { isDeepStrictEqual } from 'node:util'
import { activeBattlePass } from './battle-pass.js'
import { battlePassTaskModel } from './battle-pass-tasks.js'
import { staminaSyncDue } from './stamina.js'
import { workCompare, workSerialize } from './production-work-fractions.js'
import { stableEcology } from './handlers/ecology.js'
import { lockProjection } from './ecology-locks.js'
import { hasActiveHeroFood } from './hero-food.js'

// One observation window per live client. Its key is published with a
// successful player generation, never as part of the persistent save.
const windows = new WeakMap()

function scope(game, session) {
    let window = windows.get(session)
    if (
        !window ||
        window.tables !== game.tables ||
        window.policy !== game.productionWorkPolicy ||
        window.owner !== session.id ||
        window.token !== session.token
    ) {
        window = {
            tables: game.tables,
            policy: game.productionWorkPolicy,
            token: session.token,
            owner: session.id,
            key: Symbol(),
        }
        windows.set(session, window)
    }
    return window
}

// Called only after the entry transaction commits. Login prepared the
// household, not every ordinary observer (notably tasks and the battle pass).
export function recordEntryWork(game, session, now) {
    if (game.store.layoutVersion !== 5) return
    const window = scope(game, session)
    window.entry = {
        now,
        token: game.store.readCacheToken(session.id),
        revision: game.store.requestRevision(session.id),
    }
    game.store.acknowledgeRequestSources(session.id, game.store.requestSources(session.id))
}
export function entryObservation(game, session) {
    const entry = scope(game, session).entry
    return entry
}

function solo(tables, state) {
    return (
        !state.sharedTeamRun &&
        !state.trialGroup &&
        !state.abyssRun &&
        !state.storyCampaign &&
        !state.cultTrial &&
        !state.entrust?.run &&
        !state.combat?.npcDuel &&
        tables.find('world_city', state.world.map_id)?.type === 1
    )
}

function onlyWorkClock(previous, next) {
    const a = previous.collections.get('home')?.value.head
    const b = next.collections.get('home')?.value.head
    if (!a?.productionWork || !b?.productionWork) return false
    return isDeepStrictEqual(
        { ...a, productionWork: { ...a.productionWork, settledAt: b.productionWork.settledAt } },
        b,
    )
}

function clean({ changes, index }, previous, prefix) {
    if (this.blocked) return false
    // Exact, already accepted movement deltas are part of the input. A new
    // position or profile write from the current handler still needs a commit.
    if (prefix) {
        if (
            !isDeepStrictEqual(changes.core, prefix.changes.core) ||
            !isDeepStrictEqual(changes.position, prefix.changes.position)
        )
            return false
    } else if (changes.core.length || changes.position.length) return false
    for (const [kind, key] of changes.rows) {
        if (
            kind.startsWith('enemyPresentation:') ||
            kind === 'enemyActivations' ||
            (kind === 'checkpoint' && key === 'nextEnemyGeneration')
        )
            continue
        return false
    }
    for (const [name] of changes.collections) {
        if (name === 'worldObjectAoi.agents') continue
        if (this.calendar && ['worldObjects', 'worldDailyCollectionClock', 'battlePass.seasons'].includes(name))
            continue
        if (name !== 'home' || !onlyWorkClock(previous, index)) return false
    }
    return true
}

// A visible generation proves that ordinary observers already ran. Across
// seconds we also need the timer plan and clocks specific to ordinary RPCs.
// Keep live work, elapsed buff durations and expiring items on the full path.
function quiet(game, session, state, from, now, ms, workPlan) {
    const { tables, activities } = game
    const work = state.home?.productionWork
    if (
        !Number.isSafeInteger(now) ||
        now < from ||
        !Number.isSafeInteger(ms) ||
        hasActiveHeroFood(state) ||
        state.mountNoFoodRuntime ||
        (!workPlan.handlesShortcuts && state.itemShortcuts?.length) ||
        Object.keys(state.medicine?.tracked ?? {}).length ||
        Object.values(state.combat?.friendlyPets ?? {}).some((row) => row.alive_state === 1) ||
        Object.values(state.home?.productionJobs ?? {}).some((rows) => rows.length) ||
        (work &&
            (!game.productionWorkPolicy ||
                work.policyVersion !== game.productionWorkPolicy.policyId ||
                work.nextAt !== null ||
                Object.keys(work.jobs).length ||
                workCompare(work.settledAt, from) > 0)) ||
        activities.day(from) !== activities.day(now) ||
        staminaSyncDue(tables, state, now)
    )
        return false
    const due = game.maintenancePlan(state, session, session.id, now, ms)
    if (due && Object.keys(due).some((k) => k !== 'durable' && k !== 'worldCollectionReady' && due[k])) return false
    workPlan.householdReady = true
    if (work && workCompare(work.settledAt, now) < 0) workPlan.idleClock = workSerialize(now)
    if (due?.worldCollectionReady && !workPlan.handlesCalendar) return false
    workPlan.calendarReady = !!due?.worldCollectionReady
    for (const row of activities.rows) {
        if (!row.guideTaskId || activities.guideIssues.has(row.id)) continue
        const w = activities.window(row, now)
        if (from < w.start_time && now >= w.start_time && now <= w.end_time) return false
    }
    const season = activeBattlePass(tables, now)
    if (season?.row !== activeBattlePass(tables, from)?.row) return false
    if (season) {
        const { hour, visibilityTimes } = battlePassTaskModel(tables)
        const day = (t) => Math.floor((t + (8 - hour) * 3600) / 86400)
        if (day(now) !== day(from) || visibilityTimes.some((at) => from < at && at <= now)) return false
    }
    return true
}
export function ordinaryRequestQuiet(game, session, state, from, now, ms, capabilities = {}) {
    const plan = { ...capabilities }
    return quiet(game, session, state, from, now, ms, plan) ? plan : null
}

export function sceneObservation(game, session, now, ms, canReuse = true) {
    if (
        !session.entered ||
        game.store.layoutVersion !== 5 ||
        game.store.commitHook ||
        game.teamV2.runs.routingVersion.get(session.id)?.run_id
    )
        return
    const window = scope(game, session)
    return {
        key: { owner: window.key, now },
        clean,
        finish(state, extra, before, calendar) {
            // A real daily reset must commit even if the remaining observers
            // are up to date. Only reuse its result on a later generation.
            this.calendar = calendar
            this.blocked =
                !solo(game.tables, state) ||
                (calendar
                    ? extra !== before.length ||
                      before.some((p) => !calendarNotices.has(game.protocol.byId.get(p.id)?.name))
                    : canReuse
                      ? extra !== 0
                      : extra !== 0 &&
                        (extra !== 1 ||
                            before.length !== 1 ||
                            before[0].id !== game.protocol.byName.get('CSProtoWorldEcologySync').id))
        },
        reuse(prior, source) {
            if (prior?.owner !== window.key) {
                if (
                    source &&
                    window.entry &&
                    window.entry.token === game.store.readCacheToken(session.id) &&
                    solo(game.tables, source)
                )
                    quiet(game, session, source, window.entry.now, now, ms, this)
                return false
            }
            if (!canReuse && !stableEcology(game.tables, source, now, session.requestProjections?.get(lockProjection)))
                return false
            if (prior.now === now) return true
            return !!source && quiet(game, session, source, prior.now, now, ms, this)
        },
    }
}

const calendarNotices = new Set(['CSProtoWorldMapSync', 'CSProtoSceneModeChange', 'SCProtoBattlePassBatchTaskSync'])
