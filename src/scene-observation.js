import { isDeepStrictEqual } from 'node:util'
import { activeBattlePass } from './battle-pass.js'
import { battlePassTaskModel } from './battle-pass-tasks.js'
import { staminaSyncDue } from './stamina.js'
import { workSerialize } from './production-work-fractions.js'

// One observation window per live client. Its key is published with a
// successful player generation, never as part of the persistent save.
const windows = new WeakMap()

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
        if (name !== 'home' || !onlyWorkClock(previous, index)) return false
    }
    return true
}

// A visible generation proves that ordinary observers already ran. Across
// seconds we also need the timer plan and clocks specific to ordinary RPCs.
// Keep live work, elapsed buff durations and expiring items on the full path.
function quiet(game, session, state, from, now, ms) {
    const { tables, activities } = game
    const work = state.home?.productionWork
    if (
        !Number.isSafeInteger(now) ||
        now <= from ||
        !Number.isSafeInteger(ms) ||
        state.heroFood ||
        state.mountNoFoodRuntime ||
        state.itemShortcuts?.length ||
        Object.keys(state.medicine?.tracked ?? {}).length ||
        Object.values(state.combat?.friendlyPets ?? {}).some((row) => row.alive_state === 1) ||
        Object.values(state.home?.productionJobs ?? {}).some((rows) => rows.length) ||
        (work &&
            (!game.productionWorkPolicy ||
                work.policyVersion !== game.productionWorkPolicy.policyId ||
                work.nextAt !== null ||
                Object.keys(work.jobs).length ||
                work.settledAt.d !== '1' ||
                work.settledAt.n !== String(from))) ||
        activities.day(from) !== activities.day(now) ||
        staminaSyncDue(tables, state, now) ||
        game.maintenancePlan(state, session, session.id, now, ms)
    )
        return false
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

export function sceneObservation(game, session, now, ms, canReuse = true) {
    if (
        !session.entered ||
        game.store.layoutVersion !== 5 ||
        game.store.commitHook ||
        game.teamV2.runs.routingVersion.get(session.id)?.run_id
    )
        return
    let window = windows.get(session)
    if (
        !window ||
        window.tables !== game.tables ||
        window.policy !== game.productionWorkPolicy ||
        window.token !== session.token
    ) {
        window = { tables: game.tables, policy: game.productionWorkPolicy, token: session.token, key: Symbol() }
        windows.set(session, window)
    }
    return {
        key: { owner: window.key, now },
        clean,
        reuse(prior, source) {
            // A refresh can expire or generate events. Run it in full, then
            // check its actual changes before merging an idle clock write.
            if (!canReuse || prior?.owner !== window.key) return false
            if (prior.now === now) return true
            if (!source || !quiet(game, session, source, prior.now, now, ms)) return false
            // Reconciliation of an already adopted idle ledger writes just this cursor.
            if (source.home?.productionWork) this.idleClock = workSerialize(now)
            return true
        },
    }
}
