import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/home-empty-work-policy.json' with { type: 'json' }
import { finishConditionLeaves } from './finish-condition-engine.js'
import { parsePetGuid } from './pet-guid.js'

const models = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    enabled = () =>
        policy.enabled === true &&
        policy.approved === true &&
        policy.origin === 'LOCAL' &&
        policy.version === 1 &&
        policy.condition === 15091 &&
        policy.satiety === 'exact-zero' &&
        policy.unit === 'hours' &&
        policy.clock === 'continuous-server-work-including-proven-offline'
function warn(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[home-empty-work] ' + JSON.stringify({ reason, action: 'preserve-production-skip-unproven-progress' }),
        )
    } catch {}
}
function saved(state) {
    const row = state.homeEmptyWorkProgress,
        owner = state.player?.basic_info?.id
    if (!positive(owner)) return null
    if (row === undefined) return { version: 1, owner, revision: 0, maxSeconds: 0, active: {}, nextAt: null }
    if (
        !object(row) ||
        row.version !== 1 ||
        row.owner !== owner ||
        !uint(row.revision) ||
        !uint(row.maxSeconds) ||
        !object(row.active) ||
        (row.nextAt !== null && !positive(row.nextAt)) ||
        Object.values(row.active).some(
            (v) =>
                !object(v) ||
                typeof v.key !== 'string' ||
                !v.key.length ||
                v.key.length > 512 ||
                !positive(v.start) ||
                (v.until !== null && !positive(v.until)),
        )
    ) {
        warn('invalid-ledger')
        return null
    }
    try {
        if (
            row.maxSeconds > 0 &&
            (!object(row.witness) ||
                !positive(row.witness.startedAt) ||
                !positive(row.witness.endedAt) ||
                row.witness.endedAt - row.witness.startedAt !== row.maxSeconds)
        )
            throw Error('witness')
        for (const guid of [...Object.keys(row.active), ...(row.maxSeconds ? [row.witness.pet] : [])]) {
            const identity = parsePetGuid(guid)
            if (identity.type !== 2 || identity.ownerId !== owner || identity.guid !== guid) throw Error('owner')
        }
    } catch {
        warn('invalid-work-witness')
        return null
    }
    return row
}
export function homeEmptyWorkRule(tables, tokens) {
    return !!(
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 2 &&
        tokens[0] === 15091 &&
        positive(tokens[1]) &&
        uint(tokens[1] * 3600) &&
        tables.find('common_condition', 15091)?.name === 'KiboHomeWorkOvertime' &&
        tables.find('common_condition', 15091)?.type === 0
    )
}
export function homeEmptyWorkValue(tables, state, tokens) {
    if (!homeEmptyWorkRule(tables, tokens)) return null
    const row = saved(state)
    return row ? (row.maxSeconds >= tokens[1] * 3600 ? tokens[1] : 0) : null
}
function thresholds(tables) {
    if (!models.has(tables)) {
        const found = new Set()
        for (const row of tables.get('achievement'))
            for (const tokens of finishConditionLeaves(row.finishCondition))
                if (homeEmptyWorkRule(tables, tokens)) found.add(tokens[1] * 3600)
        models.set(
            tables,
            [...found].sort((a, b) => a - b),
        )
    }
    return models.get(tables)
}
function publish(tables, state, previous, next) {
    const target = thresholds(tables).find((n) => n > next.maxSeconds)
    next.nextAt = null
    for (const row of Object.values(next.active)) {
        const at = target === undefined ? null : Math.min(row.start + target, row.until ?? Infinity)
        if (positive(at)) next.nextAt = next.nextAt === null ? at : Math.min(next.nextAt, at)
    }
    if (target === undefined) next.active = {}
    if (JSON.stringify(previous) === JSON.stringify(next)) return false
    if (previous.revision === 0xffffffff) {
        warn('revision-exhausted')
        return false
    }
    next.revision = previous.revision + 1
    markAchievementSource(state, 'home-empty-work')
    state.homeEmptyWorkProgress = next
    return true
}
function credit(next, row, at, pet) {
    const end = Math.min(at, row.until ?? at),
        seconds = Math.max(0, Math.floor(end) - row.start)
    if (uint(seconds) && seconds > next.maxSeconds) {
        next.maxSeconds = seconds
        next.witness = { pet, startedAt: row.start, endedAt: Math.floor(end), key: row.key }
    }
}
// A worker can run out and hit a full warehouse in the same offline pass.
// Open just this worker at the real depletion boundary, without advancing
// any other work clocks or inferring time from the original station date.
export function startTimedEmptyWork(tables, state, pet, key, at) {
    if (
        !enabled() ||
        !positive(at) ||
        pet.satiety_val !== 0 ||
        pet.type !== 1 ||
        pet.trial ||
        pet.trail ||
        pet.is_trial ||
        pet.abyss
    )
        return
    try {
        const previous = saved(state)
        if (!previous || !thresholds(tables).some((limit) => limit > previous.maxSeconds)) return
        const identity = parsePetGuid(pet.guid)
        if (identity.type !== 2 || identity.ownerId !== previous.owner || identity.guid !== pet.guid) return
        const existing = previous.active[pet.guid]
        if (existing?.key === key && existing.start <= at && existing.until === null) return
        publish(tables, state, previous, {
            ...previous,
            active: { ...previous.active, [pet.guid]: { key, start: at, until: null } },
        })
    } catch {
        warn('unavailable-timed-work-start')
    }
}
// Called by existing producers at the actual event time, including offline
// catch-up. This prevents a later observer from extending through food/fullness.
export function stopHomeEmptyWork(tables, state, pet, at) {
    if (!enabled() || !state.homeEmptyWorkProgress || !Number.isFinite(at) || at <= 0) return false
    try {
        const previous = saved(state),
            row = previous?.active[pet]
        if (!row) return false
        const next = { ...previous, active: { ...previous.active } }
        credit(next, row, at, pet)
        delete next.active[pet]
        return publish(tables, state, previous, next)
    } catch {
        warn('unavailable-work-end')
        return false
    }
}
// Offers come only from home-work-state's current validated owner/binding/job
// projection, never from client auto_state. No old job start is backfilled.
export function observeHomeEmptyWork(tables, state, now, offers) {
    if (!enabled() || !positive(now)) return false
    if (!state.homeEmptyWorkProgress && !offers.some((source) => source.active && source.pet.satiety_val === 0))
        return false
    try {
        const previous = saved(state)
        if (!previous) return false
        const next = { ...previous, active: {} },
            target = thresholds(tables).find((n) => n > previous.maxSeconds)
        if (target === undefined) return false
        for (const source of offers) {
            if (source.pet.satiety_val !== 0) continue
            const pet = source.pet.guid,
                old = previous.active[pet],
                same = old?.key === source.key && old.start <= now,
                gap = same && old.until !== null && source.from > old.until
            if (same && gap) credit(next, old, old.until, pet)
            const until = positive(source.until) ? source.until : null
            if (!source.active) {
                const end = Math.min(old?.until ?? Infinity, until ?? Infinity)
                if (same && positive(end) && now >= end) credit(next, { ...old, until: end }, end, pet)
                continue
            }
            const row = same && !gap ? { ...old, until } : { key: source.key, start: now, until }
            if (same && !gap && (now >= row.start + target || (until !== null && now >= until)))
                credit(next, row, now, pet)
            if (until === null || now < until) next.active[pet] = row
        }
        return publish(tables, state, previous, next)
    } catch {
        warn('unavailable-current-work-source')
        return false
    }
}
export function homeEmptyWorkDue(state, now) {
    const row = state.homeEmptyWorkProgress
    return !!(
        enabled() &&
        row?.version === 1 &&
        row.owner === state.player?.basic_info?.id &&
        uint(row.revision) &&
        uint(row.maxSeconds) &&
        positive(row.nextAt) &&
        now >= row.nextAt
    )
}
