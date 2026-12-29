import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { nextHomeAt } from './home-deadlines.js'
import { workCompare } from './production-work-fractions.js'
import { equalData } from './plain-data.js'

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
// Once a full pass has established stable inputs, the next deadline covers
// unit completions, fatigue, displayed satiety changes and entering a new slot.
export function productionIdle(state, now) {
    const home = readDraftBranch(state, 'home')
    if (readDraftField(home, 'automation')?.farm?.behind) return false
    const work = readDraftField(home, 'productionWork')
    const epochs = Object.keys(work?.jobs ?? {}).length
    if (work?.nextAt != null && (!epochs || !(now < work.nextAt))) return false
    if (epochs && (!Number.isSafeInteger(now) || workCompare(work.settledAt, now) > 0)) return false
    let managed = 0,
        running = false
    for (const [build, jobs] of Object.entries(readDraftField(home, 'productionJobs') ?? {})) {
        let active = false
        for (const job of jobs) {
            const hatch = job.kind === 'hatch'
            if (
                hatch &&
                (job.count !== 1 ||
                    ![1, 2, 3].includes(job.reportedPhase) ||
                    job.reportedDone !== (job.reportedPhase === 3 ? 1 : 0))
            )
                return false
            if (job.workEpoch === undefined) {
                if (epochs || !hatch) return false
                continue
            }
            const entry = work?.jobs?.[job.workEpoch]
            if (
                !entry ||
                entry.epoch !== job.workEpoch ||
                entry.buildGuid !== build ||
                entry.kind !== (job.kind ?? 'ordinary') ||
                entry.productGuid !== job.guid ||
                entry.productId !== job.productId ||
                entry.count !== job.count ||
                entry.notBefore !== undefined ||
                entry.paused ||
                entry.legacyUnpriced ||
                job.workCompleted !== job.reportedDone ||
                (!hatch && job.bonusThrough !== job.reportedDone)
            )
                return false
            managed++
            if (job.workCompleted === job.count) {
                if (!entry.completedAt) return false
                continue
            }
            if (active) continue
            if (hatch && job.reportedPhase !== 2) return false
            if (
                entry.worker !== '0' &&
                (!work.pets?.[entry.worker] ||
                    entry.budget === null ||
                    (!hatch && (entry.admittedUnit !== job.workCompleted || entry.admittedPet !== entry.worker)))
            )
                return false
            active = true
            running = true
        }
    }
    return managed === epochs && (!epochs || running === (work.nextAt !== null))
}
export function householdCalm(game, session, inputs, now) {
    const memo = memos.get(session)
    if (
        !memo ||
        memo.owner !== session.id ||
        memo.tables !== game.tables ||
        memo.work !== game.productionWorkPolicy ||
        memo.automation !== game.homeAutomationPolicy ||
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
        inputs,
        from: now,
        until,
        driven,
    })
}
