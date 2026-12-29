import { journeyModel } from './journey.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// Each 11880 can update only a subset of targets. Do not lose a receipt
// because the recorder included default zeroes on a later partial update.
export function capturedJourney(tables, syncs) {
    const { byTarget, owner } = journeyModel(tables)
    const ledger = { version: 1, targets: {}, tasks: {}, traceId: 0, pointMask: 0, windowShow: 0 }
    for (const data of syncs) {
        if (uint(data.trace_id)) ledger.traceId = data.trace_id
        if (uint(data.reward_index)) ledger.pointMask = (ledger.pointMask | data.reward_index) >>> 0
        if (uint(data.window_show)) ledger.windowShow = Math.max(ledger.windowShow, data.window_show)
        for (const row of data.journey_task ?? []) {
            if (row.task_reward_status === 2) ledger.tasks[row.task_id] = { complete: true, claimed: true }
        }
        for (const row of data.journey_target ?? []) {
            const target = byTarget.get(row.target_id),
                status = row.target_reward_status ?? 0
            if (!target || ![0, 1, 2].includes(status)) continue
            const progress = row.target_progress?.[0]
            const kind = target.tokens[0]
            const raw = progress?.condition_id === kind && uint(progress.condition_val) ? progress.condition_val : 0
            // 16074 is one cumulative counter across milestones, never
            // currency to credit or an extra line in the financial report.
            if (kind === 16074 && raw && target.supported && owner.has(target.id))
                ledger.capturedSaleIncome = Math.max(ledger.capturedSaleIncome ?? 0, raw)
            const previous = ledger.targets[target.id]
            if (previous?.claimed || (previous?.complete && !status)) continue
            const value = status ? target.targetParam : Math.min(raw, target.targetParam)
            if (!value) continue
            ledger.targets[target.id] = {
                value,
                complete: status > 0,
                claimed: status === 2,
                ...(status && raw > value ? { reportedValue: raw } : {}),
            }
        }
    }
    return ledger
}
