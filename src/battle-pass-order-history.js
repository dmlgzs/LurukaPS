const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)

// Receipt GUIDs identify successful submissions. Lifetime totals and rewards
// do not identify the week in which those submissions happened.
export function battlePassOrderHistoryCount(receipts, start, end, now) {
    const result = { count: 0, invalid: 0 }
    if (receipts === undefined) return result
    if (!object(receipts)) return { ...result, invalid: 1 }
    for (const [guid, row] of Object.entries(receipts)) {
        const id = Number(guid)
        if (
            !uint(id) ||
            id === 0 ||
            String(id) !== guid ||
            !object(row) ||
            !uint(row.id) ||
            row.id === 0 ||
            !uint(row.level) ||
            row.level === 0 ||
            !Number.isSafeInteger(row.time) ||
            row.time <= 0
        ) {
            result.invalid++
            continue
        }
        if (row.time < start || row.time >= end) continue
        if (row.time <= now) result.count++
        else result.nextEligibleTime = Math.min(result.nextEligibleTime ?? row.time, row.time)
    }
    return result
}

export function reconcileBattlePassOrderHistory(state, prepared, now, rows, weekEnd) {
    const eligible = rows.filter(
        (row) =>
            row.supported &&
            row.event &&
            row.kind === 15003 &&
            row.type === 2 &&
            !row.showCondition &&
            !row.showTime &&
            !row.endTime &&
            row.args.length === 3 &&
            row.args[0] === 0 &&
            row.args[1] === 0 &&
            row.args[2] === row.param,
    )
    if (!eligible.length) return false
    const period = prepared.ledger.tasks.week,
        start = Math.max(weekEnd - 7 * 86400, prepared.season.start),
        end = Math.min(weekEnd, prepared.season.effectiveEnd + 1),
        signature = JSON.stringify([
            prepared.key,
            period.key,
            start,
            end,
            eligible.map((row) => [row.id, row.teamId, row.param]).sort(([a], [b]) => a - b),
        ])
    const old = period.order_history_recovery
    if (
        old?.version === 1 &&
        old.source === 'server-order-receipts' &&
        old.signature === signature &&
        (old.nextEligibleTime === undefined || now < old.nextEligibleTime)
    )
        return false
    const observed = battlePassOrderHistoryCount(state.homeExchange?.orderReceipts, start, end, now),
        previous = period.counts[15003] ?? 0,
        count = Math.max(previous, Math.min(Math.max(...eligible.map((row) => row.param)), observed.count))
    const priorArchive = period.order_history_recovery_archive,
        archive = priorArchive === undefined ? [] : Array.isArray(priorArchive) ? priorArchive : [priorArchive]
    const next = {
        ...period,
        counts: { ...period.counts, 15003: count },
        order_history_recovery: {
            version: 1,
            source: 'server-order-receipts',
            signature,
            season_key: prepared.key,
            week_key: period.key,
            start,
            end,
            observed_at: Math.floor(now),
            ...observed,
            previous_count: previous,
            resulting_count: count,
        },
        ...(old !== undefined ? { order_history_recovery_archive: [...archive, old] } : {}),
    }
    const ledger = {
        ...prepared.ledger,
        tasks: { ...prepared.ledger.tasks, week: next },
        ...(count !== previous ? { taskRevision: (prepared.ledger.taskRevision ?? 0) + 1 } : {}),
    }
    state.battlePass = { ...state.battlePass, seasons: { ...state.battlePass.seasons, [prepared.key]: ledger } }
    prepared.ledger = ledger
    if (count !== previous || observed.invalid || old !== undefined) {
        const log = observed.invalid ? console.warn : console.info
        log(
            '[battle-pass-order-history]',
            JSON.stringify({
                event: 'history-recovery-projection',
                season: prepared.key,
                week: period.key,
                eligibleHistory: observed.count,
                invalid: observed.invalid,
                previous,
                count,
                previousSourceArchived: old !== undefined,
            }),
        )
    }
    return true
}
