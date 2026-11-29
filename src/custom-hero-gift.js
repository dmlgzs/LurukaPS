import policy from '../configs/custom-hero-gift-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { grantGachaAcquisition } from './gacha-acquisition.js'

// This shares the existing self-choice acquisition ledger, not gacha rolls,
// histories, guarantees, or extra currencies. Overflow is explicit LOCAL policy.
export function grantCustomHeroGift(tables, state, plan) {
    ensure(
        policy.schemaVersion === 1 &&
            policy.origin === 'LOCAL' &&
            policy.duplicateRule === 'existing-self-choice-grade-item-without-gacha-additions',
        'Unknown custom hero gift settlement policy',
        ErrorCode.GameConfig,
    )
    ensure(
        plan.length > 0 && plan.every((item) => item.itemtype === 1 && item.itemnum === 1),
        'Custom hero gift reward family is not implemented',
        ErrorCode.FunctionClosed,
    )
    const rewards = []
    let newHero = false
    for (const item of plan) {
        const config = tables.find('hero', item.itemid)
        ensure(config, 'Custom hero gift prototype is unavailable', ErrorCode.GameConfig)
        ensure(config.isUsable === 1, 'Custom hero gift prototype is not playable', ErrorCode.FunctionClosed)
        const acquisition = grantGachaAcquisition(tables, state, item, { extra: false })
        rewards.push(...acquisition.delivered)
        newHero ||= acquisition.newHero
    }
    return { rewards, newHero }
}
