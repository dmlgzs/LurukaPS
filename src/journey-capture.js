import { journeyModel } from './journey.js'
import { journeyPointRows, hasJourneyPointClaim } from './journey-point-rewards.js'
import { journeySelectionSource } from './journey-selection-source.js'
import { GameError } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// Each 11880 can update only a subset of targets. Do not lose a receipt
// because the recorder included default zeroes on a later partial update.
export function capturedJourney(tables, syncs, soulIds, skipped) {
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
    const selected = syncs.findLast((data) => data.special_item?.itemid)?.special_item
    if (selected) {
        try {
            const saved = selectedReward(tables, ledger, selected, soulIds)
            if (saved) ledger.specialItem = saved
            else skipped.push('星途自选灵子（无法核对领奖标记或奖励选项）')
        } catch (error) {
            if (!(error instanceof GameError)) throw error
            skipped.push('星途自选灵子（当前奖励配置不匹配）')
        }
    }
    return ledger
}

// 0601baf3 displays the chosen item ID, including after it has been consumed.
// A matching claim bit is required. Never create an inventory instance.
function selectedReward(tables, ledger, item, soulIds) {
    const boxes = journeyPointRows(tables, { journey: ledger }).filter((row) => row.isBigReward)
    if (boxes.length !== 1 || !hasJourneyPointClaim(ledger, boxes[0])) return
    const choice = journeySelectionSource(tables, boxes[0]).choices.find((row) => row.itemid === item.itemid)
    if (
        !choice ||
        (item.itemtype && item.itemtype !== choice.itemtype) ||
        (item.itemnum && item.itemnum !== choice.itemnum)
    )
        return
    const saved = { itemid: choice.itemid, itemtype: choice.itemtype, itemnum: choice.itemnum }
    if (soulIds[item.guid]?.id === item.itemid) saved.guid = item.guid
    return saved
}
