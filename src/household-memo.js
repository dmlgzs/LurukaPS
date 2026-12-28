import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { nextHomeAt } from './home-deadlines.js'
import { workCompare } from './production-work-fractions.js'
import { equalData } from './plain-data.js'
import { activeHatchSpeedMultiplier } from './world-collection-multiplier-settings.js'

// Every ordinary request settles and re-times the whole household, although it
// hardly ever changed. Once such a pass left everything as it was, the same
// household needs no further pass until its next deadline.
const memos = new WeakMap()
// Tests and replays run the skipped steps anyway and require that they change nothing.
export const householdChecks = { verify: false }
// What those steps read outside the home itself.
const roots = [
    'pets',
    'petEggs',
    'petSatietyBalances',
    'tasks',
    'taskRecords',
    'taskEpochs',
    'taskWorkFoodWitnesses',
    'homeEmptyWorkProgress',
    'homeExchange',
    'reputations',
    'homeRevision',
    'petRevision',
    'eggRevision',
]
// Borrowed values only: nothing is copied, and none may be written to.
export function householdInputs(state) {
    const home = readDraftBranch(state, 'home')
    if (!home) return
    const values = new Map(),
        basic = readDraftField(readDraftBranch(state, 'player'), 'basic_info')
    // Its clock follows every request; householdIdle covers the rest of it.
    for (const key of Object.keys(home))
        if (key !== 'productionWork') values.set('home.' + key, readDraftField(home, key))
    for (const key of roots) values.set(key, readDraftField(state, key))
    values.set('owner', basic?.id)
    values.set('level', basic?.lv)
    return values
}
export function sameHousehold(a, b) {
    if (a === b) return true
    if (a.size !== b.size) return false
    for (const [key, value] of a)
        if (value !== b.get(key) && !(b.has(key) && equalData(value, b.get(key)))) return false
    return true
}
// Only called after validating unchanged inputs and the next home deadline.
// A managed egg can advance its exact private clock without re-projecting
// the household until a wire change, a meal, fatigue or the next slot.
export function productionIdle(state, now) {
    const home = readDraftBranch(state, 'home'),
        work = readDraftField(home, 'productionWork')
    const epochs = Object.keys(work?.jobs ?? {}).length
    if (work?.nextAt != null && (!epochs || !(now < work.nextAt))) return false
    if (epochs && (!Number.isSafeInteger(now) || !work.nextAt || workCompare(work.settledAt, now) > 0)) return false
    let managed = 0
    for (const jobs of Object.values(readDraftField(home, 'productionJobs') ?? {})) {
        for (const job of jobs) {
            if (
                job.kind !== 'hatch' ||
                job.count !== 1 ||
                ![1, 2, 3].includes(job.reportedPhase) ||
                job.reportedDone !== (job.reportedPhase === 3 ? 1 : 0)
            )
                return false
            if (job.workEpoch === undefined) {
                if (epochs) return false
                continue
            }
            const entry = work?.jobs?.[job.workEpoch]
            if (
                entry?.kind !== 'hatch' ||
                entry.productGuid !== job.guid ||
                entry.paused ||
                job.workCompleted !== job.reportedDone
            )
                return false
            managed++
        }
    }
    return managed === epochs
}
export function householdCalm(game, session, inputs, now) {
    const memo = memos.get(session)
    if (
        !memo ||
        memo.owner !== session.id ||
        memo.tables !== game.tables ||
        memo.work !== game.productionWorkPolicy ||
        memo.automation !== game.homeAutomationPolicy ||
        memo.hatchSpeed !== activeHatchSpeedMultiplier() ||
        now < memo.from ||
        now >= memo.until ||
        !sameHousehold(memo.inputs, inputs)
    )
        return
    // Equal copies would have to be compared again next time.
    memo.inputs = inputs
    return memo
}
export function rememberHousehold(game, session, state, inputs, now, driven, marketAt) {
    memos.delete(session)
    const home = { productionWork: readDraftField(readDraftBranch(state, 'home'), 'productionWork') }
    for (const [key, value] of inputs) if (key.startsWith('home.')) home[key.slice(5)] = value
    const until = nextHomeAt(
        game.productionWorkPolicy,
        { home, homeExchange: inputs.get('homeExchange') },
        now,
        marketAt,
    )
    if (!(until > now)) return
    memos.set(session, {
        owner: session.id,
        tables: game.tables,
        work: game.productionWorkPolicy,
        automation: game.homeAutomationPolicy,
        hatchSpeed: activeHatchSpeedMultiplier(),
        inputs,
        from: now,
        until,
        driven,
    })
}
