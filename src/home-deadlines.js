import { workCompare } from './production-work-fractions.js'
import { activeHatchSpeedMultiplier } from './world-collection-multiplier-settings.js'

// Persist only an index hint from the same clocks used by productionDue,
// productionWorkDue, ranchDue, collectionDue and homeEmptyWorkDue. No reward,
// random draw, balance or time cursor changes during projection or migration.
function earlier(a, b) {
    return Number.isSafeInteger(b) && b > 0 && (a === null || b < a) ? b : a
}
export function workDeadline(home) {
    return earlier(null, home.productionWork?.nextAt)
}
export function queueDeadline(jobs) {
    let next = null
    for (const job of jobs) {
        if (job.workEpoch !== undefined) continue
        const done = job.reportedDone ?? 0
        if (
            !Number.isSafeInteger(job.start) ||
            !Number.isSafeInteger(job.seconds) ||
            job.seconds <= 0 ||
            !Number.isSafeInteger(done) ||
            done < 0 ||
            !Number.isSafeInteger(job.count) ||
            done >= job.count
        )
            continue
        next = earlier(
            next,
            job.kind === 'hatch' && job.reportedPhase === 1 ? job.start : job.start + (done + 1) * job.seconds,
        )
    }
    return next
}
export function ranchDeadline(ranch) {
    let next = null
    for (const pet of ranch.product_pets ?? [])
        for (const clock of pet.drop_times ?? []) next = earlier(next, clock.time)
    return next
}
export function collectionDeadline(job) {
    if (job.blocked || job.pet === '0') return null
    let next = null
    for (const clock of job.clocks ?? []) next = earlier(next, clock.next)
    return next
}

// Only a clean observation can sleep. The caller supplies the store's
// generation token (including pending writes), never just the SQL revision.
const wakes = new WeakMap()
export function homeTimersSleeping(session, token, tables, policy, now) {
    const wake = wakes.get(session)
    return (
        !!wake &&
        wake.token === token &&
        wake.tables === tables &&
        wake.policy === policy &&
        wake.hatchSpeed === activeHatchSpeedMultiplier() &&
        Number.isSafeInteger(now) &&
        now >= wake.from &&
        now < wake.at &&
        now <= 0xffffffff
    )
}
export function scheduleHomeTimers(session, token, tables, policy, state, now, marketAt) {
    if (!session || !token) return
    const at = nextHomeAt(policy, state, now, marketAt)
    if (at > now) wakes.set(session, { token, tables, policy, from: now, at, hatchSpeed: activeHatchSpeedMultiplier() })
}
// Nothing when a clock is unknown and every check must run as before.
export function nextHomeAt(policy, state, now, marketAt) {
    if (!Number.isSafeInteger(now) || now < 1) return
    const home = state.home
    let at = marketAt
    if (policy && home?.productionWork) {
        if (workCompare(now, home.productionWork.settledAt) < 0) return
        at = Math.min(at, home.productionWork.nextAt ?? Infinity)
    }
    for (const jobs of Object.values(home?.productionJobs ?? {})) {
        // Unrecognised legacy clocks must still pass through the original predicates.
        for (const j of jobs) {
            if (j.workEpoch !== undefined) continue // Includes egg phase transitions at the work ledger deadline.
            if (
                ![j.start, j.seconds, j.count, j.reportedDone ?? 0].every(Number.isSafeInteger) ||
                j.seconds <= 0 ||
                j.start <= 0 ||
                j.count <= 0
            )
                return
        }
        at = Math.min(at, queueDeadline(jobs) ?? Infinity)
    }
    for (const ranch of Object.values(home?.ranches ?? {})) at = Math.min(at, ranchDeadline(ranch) ?? Infinity)
    for (const job of Object.values(home?.collectionProduction ?? {})) {
        if (!job || job.blocked || job.pet === '0') continue
        if (!Array.isArray(job.clocks)) return
        for (const clock of job.clocks) at = Math.min(at, clock?.next)
    }
    if (home?.automation?.nextAt) at = Math.min(at, home.automation.nextAt)
    for (const row of state.homeExchange?.box ?? []) at = Math.min(at, row.shippingAt)
    for (const row of state.homeExchange?.shipments ?? []) at = Math.min(at, row.settleAt)
    for (const row of Object.values(state.medicine?.cooldowns ?? {}))
        if (!row.expiryNotified) at = Math.min(at, row.expire)
    return at
}
export function createHomeIndexes(db) {
    for (const table of ['home', 'home_buildings']) {
        db.exec(`CREATE INDEX ${table}_next ON ${table}(next_at_s,account_id) WHERE next_at_s>0`)
    }
}
export function homeDeadlines(db) {
    // Older v5 tables cannot accept the new row kinds. Only these files
    // need to inspect the embedded clocks, never the full player state.
    const split = db.prepare("SELECT 1 FROM pragma_table_info('home') WHERE name='clock_version'").get()
    const prior = split
        ? ''
        : `
        UNION ALL SELECT account_id,json_extract(extra,'$.perennialWaterSchedule.next_at') FROM home WHERE kind='home'
        UNION ALL SELECT account_id,json_extract(extra,'$.dnaTreeSchedule.next_at') FROM home WHERE kind='home'
        UNION ALL SELECT account_id,json_extract(j.value,'$.shippingAt') FROM home,json_each(home.extra,'$.box') j
            WHERE kind='homeExchange' AND j.type='object'
        UNION ALL SELECT account_id,json_extract(j.value,'$.settleAt') FROM home,json_each(home.extra,'$.shipments') j
            WHERE kind='homeExchange' AND j.type='object'`
    return db.prepare(`SELECT account_id,min(next_at_s) AS deadline FROM (
        SELECT account_id,next_at_s FROM home WHERE next_at_s>0 AND next_at_s<=@now
        UNION ALL
        SELECT account_id,next_at_s FROM home_buildings WHERE next_at_s>0 AND next_at_s<=@now
        ${prior}
    ) ${split ? '' : "WHERE typeof(next_at_s)='integer' AND next_at_s>0 AND next_at_s<=@now"}
    GROUP BY account_id ORDER BY deadline,account_id`)
}
