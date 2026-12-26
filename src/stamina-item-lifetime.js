import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { resourceRequestTime } from './currency-spending-context.js'

const models = new WeakMap()
const day = 86400,
    week = 7 * day

// Only weekly consumable rows with an explicit stamina replacement.
// Other limited resources have their own ledgers and expiry semantics.
export function staminaItemModel(tables) {
    let model = models.get(tables)
    if (model) return model
    const hour = Number(tables.get('game').find((row) => row.title === 'DAILY_REFRESH_TIME')?.value)
    const items = new Map()
    for (const row of tables.get('common_timelimit_item')) {
        if (row.type !== 3 || row.existType !== 3 || tables.find('common_item', row.itemId)?.type !== 100) continue
        const reward = /^10#3#([1-9]\d*)$/.exec(row.exchangeItem)
        ensure(
            row.itemNum === 1 &&
                !items.has(row.itemId) &&
                /^\d+$/.test(row.existParam3) &&
                reward &&
                Number.isSafeInteger(Number(reward[1])),
            'Invalid time-limited stamina replacement',
            ErrorCode.GameConfig,
        )
        items.set(row.itemId, { weeks: Math.max(1, Number(row.existParam3)), amount: Number(reward[1]) })
    }
    ensure(Number.isInteger(hour) && hour >= 0 && hour < 24, 'Invalid timed item reset hour', ErrorCode.GameConfig)
    // 1970-01-05 was Monday. The Lua helper keeps the current boundary at equality.
    model = { items, monday: 4 * day + (hour - 8) * 3600 }
    models.set(tables, model)
    return model
}

export function staminaItemDeadline(tables, itemId, now) {
    const { items, monday } = staminaItemModel(tables)
    const row = items.get(itemId)
    if (!row) return
    now ??= resourceRequestTime() ?? Math.floor(Date.now() / 1000)
    const end = monday + (Math.ceil((now - monday) / week) + row.weeks - 1) * week
    ensure(
        Number.isSafeInteger(end) && end > now && end <= 0xffffffff,
        'Invalid stamina item expiration',
        ErrorCode.GameConfig,
    )
    return end
}
