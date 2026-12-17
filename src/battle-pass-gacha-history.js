import { readDraftField } from './dirty-rows.js'
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
function u64(value) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return null
    if (typeof value !== 'number' && typeof value !== 'string') return null
    const text = String(value)
    if (!/^\d+$/.test(text)) return null
    const number = BigInt(text)
    return number <= 0xffffffffffffffffn ? number : null
}

// A history row is one committed observation, not the quantity or number of
// reward items. Retired pools/items remain historical facts. No asset balance,
// pool totals or unqualified old season counters can supply this evidence.
export function battlePassGachaHistoryCount(history, start, end, now) {
    const result = { count: 0, invalid: 0, duplicateIds: 0, maxRecordId: '0' }
    if (history === undefined) return result
    if (!Array.isArray(history)) return { ...result, invalid: 1 }
    const seen = new Map()
    for (const row of history) {
        const id = object(row) ? u64(row.record_id) : null
        if (id === null || id === 0n) {
            result.invalid++
            continue
        }
        const key = id.toString()
        if (id > BigInt(result.maxRecordId)) result.maxRecordId = key
        const prior = seen.get(key)
        if (prior) {
            if (!prior.duplicate) result.duplicateIds++
            prior.duplicate = true
        } else seen.set(key, { row, duplicate: false })
    }
    const lower = BigInt(start),
        upper = BigInt(Math.min(end, Math.floor(now)))
    for (const { row, duplicate } of seen.values()) {
        if (duplicate) continue
        const time = u64(row.gacha_time)
        if (
            time === null ||
            time === 0n ||
            !uint(row.pool_id) ||
            row.pool_id === 0 ||
            (row.gacha_type !== undefined && (!uint(row.gacha_type) || row.gacha_type === 0)) ||
            !Array.isArray(row.item) ||
            !row.item.length ||
            !row.item.every(
                (item) =>
                    object(item) &&
                    ['item_type', 'item_id', 'item_num'].every((key) => uint(item[key]) && item[key] > 0),
            )
        ) {
            result.invalid++
            continue
        }
        if (time >= lower && time <= upper) result.count++
        else if (time >= lower && time <= BigInt(end) && time > upper)
            result.nextEligibleTime = Math.min(result.nextEligibleTime ?? Number(time), Number(time))
    }
    return result
}

export function reconcileBattlePassGachaHistory(state, prepared, now, rows) {
    const eligible = rows.filter(
        (row) =>
            row.supported &&
            row.event &&
            row.kind === 15005 &&
            row.type === 3 &&
            !row.showCondition &&
            !row.showTime &&
            !row.endTime &&
            row.args.length === 3 &&
            row.args[0] === 0 &&
            row.args[1] === 0 &&
            row.args[2] === row.param,
    )
    if (!eligible.length) return false
    const { season } = prepared,
        period = prepared.ledger.tasks.forever
    const signature = JSON.stringify([
        prepared.key,
        season.start,
        season.effectiveEnd,
        eligible.map((row) => [row.id, row.teamId, row.param]).sort(([a], [b]) => a - b),
    ])
    const old = period.gacha_history_recovery
    if (
        old?.version === 1 &&
        old.source === 'server-draw-history' &&
        old.signature === signature &&
        (old.nextEligibleTime === undefined || now < old.nextEligibleTime)
    )
        return false
    const observed = battlePassGachaHistoryCount(
        readDraftField(state, 'gacha')?.history,
        season.start,
        season.effectiveEnd,
        now,
    )
    const previous = period.counts[15005] ?? 0,
        cap = Math.max(...eligible.map((row) => row.param)),
        count = Math.max(previous, Math.min(cap, observed.count))
    const recovery = {
        version: 1,
        source: 'server-draw-history',
        signature,
        season_key: prepared.key,
        start: season.start,
        end: season.effectiveEnd,
        observed_at: Math.floor(now),
        ...observed,
        previous_count: previous,
        resulting_count: count,
    }
    const priorArchive = period.gacha_history_recovery_archive
    const archive = priorArchive === undefined ? [] : Array.isArray(priorArchive) ? priorArchive : [priorArchive]
    const nextPeriod = {
        ...period,
        counts: { ...period.counts, 15005: count },
        gacha_history_recovery: recovery,
        ...(old !== undefined ? { gacha_history_recovery_archive: [...archive, old] } : {}),
    }
    const ledger = {
        ...prepared.ledger,
        tasks: { ...prepared.ledger.tasks, forever: nextPeriod },
        ...(count !== previous ? { taskRevision: (prepared.ledger.taskRevision ?? 0) + 1 } : {}),
    }
    state.battlePass = { ...state.battlePass, seasons: { ...state.battlePass.seasons, [prepared.key]: ledger } }
    prepared.ledger = ledger
    if (count !== previous || observed.invalid || observed.duplicateIds || old !== undefined) {
        const log = observed.invalid || observed.duplicateIds ? console.warn : console.info
        log(
            '[battle-pass-gacha-history]',
            JSON.stringify({
                event: 'history-recovery-projection',
                season: prepared.key,
                eligibleHistory: observed.count,
                invalid: observed.invalid,
                duplicateIds: observed.duplicateIds,
                maxRecordId: observed.maxRecordId,
                previous,
                count,
                previousSourceArchived: old !== undefined,
            }),
        )
    }
    return true
}
