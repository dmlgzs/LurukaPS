import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { activateMonthlyEntitlement, monthlyBoundary } from './entitlement-benefits.js'
import { grantRewards, parseRewards } from './rewards.js'
export function monthlyPayload(state, isFirst = false) {
    return {
        monthly_card_info: {
            monthly_card_endtime: String(state.monthlyCard?.end_time ?? 0),
            monthly_card_client_reward_endtime: String(state.monthlyCard?.claim_until ?? 0),
        },
        is_first: isFirst,
    }
}
export function purchaseMonthly(c, config, count) {
    return activateMonthlyEntitlement(c, config, count)
}
export function registerMonthly(on, tables) {
    on('MonthlyCardReward', (c) => {
        const card = c.state.monthlyCard
        ensure(card, 'Monthly card is not active', ErrorCode.MonthlyCardNotPurchase)
        ensure(
            Number.isSafeInteger(card.end_time) &&
                card.end_time >= 0 &&
                Number.isSafeInteger(card.claim_until ?? 0) &&
                (card.claim_until ?? 0) >= 0,
            'Invalid monthly card time',
            ErrorCode.GameConfig,
        )
        ensure(card.end_time > c.now, 'Monthly card is not active', ErrorCode.MonthlyCardNotPurchase)
        if (card.claim_until > c.now) return { rewards: [] }
        const config = tables.find('monthly_card', card.config_id)
        ensure(
            config && config.purchaseSdkID === card.purchase_sdk_id,
            'Monthly card configuration missing',
            ErrorCode.GameConfig,
        )
        const daily = parseRewards(config.dailyReward)
        ensure(daily.length, 'Missing daily reward', ErrorCode.GameConfig)
        const rewards = grantRewards(c.tables, c.state, daily)
        c.state.monthlyCard = { ...card, claim_until: monthlyBoundary(tables, c.now) }
        // The ordinary inventory and currency delta precedes the callback.
        // MonthCardStore receives the next claim boundary after 18021.
        c.push('SCProtoMonthlyCardInfoSync', monthlyPayload(c.state))
        return { rewards }
    })
}
