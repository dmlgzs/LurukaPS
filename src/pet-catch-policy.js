import policy from '../configs/pet-catch-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { calculatePetCatchRate, currentPetCatchInputs } from './pet-catch-rate.js'
import { catchAttemptCount } from './pet-catch-history.js'
import { catchRollPercent } from './pet-catch-roll.js'
import { gmCatchGuaranteed } from './gm-session-battle.js'
import { homeBuffValues } from './home-buffs.js'
const realtime = new WeakMap()
const craftableCards = new WeakMap()

// 5025 has pairs of item ID and basis points. The two tiers describe
// cumulative chances, so using the scalar buff sum would be incorrect.
export function catchCardRecoveryRate(tables, state, itemId) {
    const values = homeBuffValues(tables, state, 5025)
    if (!values.length) return 0
    const rule = policy.cardRecovery
    ensure(
        rule?.userApproved === true && rule.merge === 'highest-matching-rate' && rule.trigger === 'settled-paid-hit',
        'Unknown catch card recovery policy',
        ErrorCode.FunctionClosed,
    )
    let cards = craftableCards.get(tables)
    if (!cards) {
        cards = new Set()
        for (const recipe of tables.get('products')) {
            const match = /^3#(\d+)#[1-9]\d*$/.exec(recipe.rewardId)
            if (match && !recipe.notReleased && tables.find('common_item', Number(match[1]))?.type === 410)
                cards.add(Number(match[1]))
        }
        craftableCards.set(tables, cards)
    }
    if (!cards.has(itemId)) return 0
    let rate = 0
    for (const pairs of values) {
        ensure(pairs.length > 0 && pairs.length % 2 === 0, 'Malformed catch card recovery list', ErrorCode.GameConfig)
        for (let i = 0; i < pairs.length; i += 2) {
            if (pairs[i] !== itemId) continue
            const value = pairs[i + 1]
            ensure(
                Number.isInteger(value) && value >= 0 && value <= 10000,
                'Invalid catch card recovery rate',
                ErrorCode.GameConfig,
            )
            rate = Math.max(rate, value)
        }
    }
    return rate
}

// 11914 uses integer basis points; the current client displays this value /100.
// The approved current formula and settlement use the same effective chance.
export function petCatchOutcome(value = policy, context = undefined) {
    ensure(
        value?.version === 1 &&
            value.origin === 'LOCAL' &&
            value.notOfficial === true &&
            value.probabilityUnit === 'basis-points' &&
            Number.isInteger(value.probability) &&
            value.probability >= 0 &&
            value.probability <= 10000,
        'Invalid local catch policy',
        ErrorCode.GameConfig,
    )
    if (value.strategy === 'current-client') {
        ensure(
            value.currentModel?.approved === true &&
                value.currentModel.roll === 'integer-basis-points' &&
                value.currentModel.history === 'current-admitted-spawn' &&
                value.currentModel.randRate === 'draw-percent-realtime',
            'Current catch local model is not approved',
            ErrorCode.FunctionClosed,
        )
        ensure(context, 'Current catch inputs are unavailable', ErrorCode.FunctionClosed)
        const { c, target, card, settle = false } = context
        ensure(
            !c.sharedBattle && !c.state.sharedTeamRun,
            'Shared catch probability is not implemented',
            ErrorCode.FunctionClosed,
        )
        if (!realtime.has(c.tables))
            realtime.set(
                c.tables,
                c.tables.get('game').some((r) => r.title === 'PET_CATCH_REAL_TIME_ENABLE' && r.value === '1'),
            )
        ensure(realtime.get(c.tables), 'Current probability model requires real-time catch', ErrorCode.FunctionClosed)
        const calculated = calculatePetCatchRate(
            c.tables,
            card,
            card.isFixed ? {} : currentPetCatchInputs(c, target, card, catchAttemptCount(c, target.id, card.type)),
        )
        // Override chance only after ordinary target/card/input validation.
        // This connection-local flag never changes an already sealed receipt.
        const probability = gmCatchGuaranteed(c) ? 10000 : calculated
        if (!settle) return { probability }
        const roll = probability === 10000 ? 0 : probability === 0 ? 10000 : c.randomInt(10000)
        ensure(
            Number.isSafeInteger(roll) && roll >= 0 && (roll < 10000 || (probability === 0 && roll === 10000)),
            'Invalid catch random result',
            ErrorCode.GameConfig,
        )
        return { probability, success: roll < probability, randRate: catchRollPercent(probability, roll), roll }
    }
    ensure(
        value.strategy === 'guaranteed-success' && value.probability === 10000,
        'Probabilistic catch settlement is not implemented',
        ErrorCode.FunctionClosed,
    )
    return { probability: value.probability, success: true, randRate: value.probability / 10000 }
}

export function catchCardDefinition(tables, itemId) {
    ensure(
        Number.isInteger(itemId) && itemId > 0 && itemId <= 0xffffffff,
        'Invalid catch card identifier',
        ErrorCode.CatchParamErr,
    )
    const item = tables.find('common_item', itemId)
    ensure(item, 'Missing catch card item configuration', ErrorCode.GameConfig)
    ensure(item.type === 410, 'Item is not a catch card', ErrorCode.CatchParamErr)
    ensure(
        Number.isInteger(item.subId) && item.subId > 0,
        'Invalid catch card configuration reference',
        ErrorCode.GameConfig,
    )
    // This current table has no `id` column. TDPetCatchitem.GetData keys by type.
    const rows = tables.get('pet_catchitem').filter((row) => row.type === item.subId)
    ensure(rows.length === 1, 'Missing or ambiguous catch card type configuration', ErrorCode.GameConfig)
    return { item, config: rows[0] }
}
