import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { parseRewards } from './rewards.js'
import { spend, spendCurrency } from './inventory.js'

const models = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

function submissionRows(tables, systemId) {
    let cache = models.get(tables)
    if (!cache) models.set(tables, (cache = new Map()))
    if (cache.has(systemId)) return cache.get(systemId)
    const rows = tables
        .get('game_events_subitem')
        .filter((r) => r.groupId === systemId)
        .sort((a, b) => a.unlockTime - b.unlockTime || a.id - b.id)
    ensure(
        rows.length > 0 &&
            new Set(rows.map((r) => r.id)).size === rows.length &&
            rows.every((r) => positive(r.id) && positive(r.unlockTime)),
        'Activity submission definitions are damaged',
        ErrorCode.GameConfig,
    )
    const orders = rows.map((row) => {
        const costs = parseRewards(row.subItem)
        ensure(costs.length > 0, 'Activity submission cost is missing', ErrorCode.GameConfig)
        ensure(
            costs.every((r) => [3, 10].includes(r.itemtype)),
            'Unsupported activity submission resource',
            ErrorCode.FunctionClosed,
        )
        const items = new Map(),
            currencies = new Map()
        for (const cost of costs) {
            const target = cost.itemtype === 3 ? items : currencies
            const amount = (target.get(cost.itemid) ?? 0) + cost.itemnum
            ensure(positive(amount), 'Invalid activity submission quantity', ErrorCode.GameConfig)
            target.set(cost.itemid, amount)
        }
        const rewards = parseRewards(row.reward)
        ensure(rewards.length, 'Missing activity submission reward', ErrorCode.ActivityRewardConfNone)
        return { id: row.id, unlockTime: row.unlockTime, items, currencies, rewards }
    })
    cache.set(systemId, orders)
    return orders
}

export function activitySubmissionSnapshot(catalog, entry, row, now) {
    const rows = submissionRows(catalog.tables, row.systemId),
        completed = entry.submissions ?? []
    ensure(
        Array.isArray(completed) && completed.every(positive) && new Set(completed).size === completed.length,
        'Activity submission receipts are damaged',
        ErrorCode.GameConfig,
    )
    const submitted = new Set(completed),
        start = catalog.window(row, now).start_time
    // Current06016869 anchors unlockTime to ActivityConf.startTime, shifted
    // by BusinessHour before taking the date. First page-open time is unrelated.
    const day = catalog.day(now) - catalog.day(start) + 1
    const data_list = rows.map((r) => ({ id: r.id, state: submitted.has(r.id) ? 2 : day >= r.unlockTime ? 1 : 0 }))
    const pending = data_list.findIndex((r) => r.state !== 2)
    // cur_order is not consumed by the current page; retain a one-based
    // ordinal of the first unfinished definition, clamped at the final order.
    return { cur_order: pending < 0 ? rows.length : pending + 1, finish: pending < 0, data_list }
}

export function submitActivityItems(c, catalog, request, grant) {
    const { row, entry, data } = catalog.require(c.state, c.now, request.activity_id, [30])
    const submission = submissionRows(catalog.tables, row.systemId).find((r) => r.id === request.submit_id)
    ensure(submission, 'Submission does not belong to activity', ErrorCode.ActivitySubmitItemDataError)
    ensure(
        !row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId),
        'Complete the activity guide first',
        ErrorCode.ActivitySubmitItemStateError,
    )
    const state = data.submit_item_task.data_list.find((r) => r.id === submission.id).state
    if (state === 2) {
        catalog.notifyOne(c, row)
        return []
    }
    ensure(state === 1, 'Submission day is locked', ErrorCode.ActivitySubmitItemStateError)
    const { items, currencies } = submission
    if (items.size) spend(c.state, items, 0, c.now)
    for (const [id, count] of currencies) spendCurrency(c.state, id, count)
    const rewards = grant(c, submission.rewards)
    ;(entry.submissions ??= []).push(submission.id)
    catalog.notifyOne(c, row)
    return rewards
}
