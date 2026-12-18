import { previewGrowupMoney } from './growup-finance.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { growupDefinitions } from './growup-definition-index.js'
import { cultTrialAttributeChanges } from './growup-reward-modifiers.js'

export function growupTrialRewardEffects(tables, trial, star) {
    ensure(
        Number.isSafeInteger(star) && star >= 1 && star <= 3,
        'Invalid cultivation reward star',
        ErrorCode.GameConfig,
    )
    const text = String(trial.effect1).split('|')[star - 1],
        definitions = growupDefinitions(tables),
        ids = String(text ?? '')
            .split('#')
            .map(Number)
    ensure(
        ids.length > 0 && ids.every((id) => Number.isSafeInteger(id) && definitions.effects.has(id)),
        'Cultivation trial reward bundle is unavailable',
        ErrorCode.GameConfig,
    )
    return ids.map((id) => definitions.effects.get(id))
}
export function growupTrialAttributeChanges(tables, g, trial, star) {
    const values = new Map()
    for (const effect of growupTrialRewardEffects(tables, trial, star)) {
        if (effect.type !== 3) continue
        for (const change of cultTrialAttributeChanges(tables, g, trial.systemId, effect.Id))
            values.set(change.attr_id, (values.get(change.attr_id) ?? 0) + change.attr_value)
    }
    return [...values].map(([attr_id, attr_value]) => ({ attr_id, attr_value }))
}
export function applyGrowupTrialOtherRewards(system, g, trial, star, randomInt, deferred = false) {
    const effects = growupTrialRewardEffects(system.tables, trial, star).filter(
        (effect) => effect.type !== 3 && (deferred ? effect.type === 34 : effect.type !== 34),
    )
    if (effects.length) system.effects(g, trial.systemId, effects.map((effect) => effect.Id).join('|'), randomInt)
}

export function growupTrialMoneyReward(tables, g, trial, star) {
    return growupTrialRewardEffects(tables, trial, star)
        .filter((effect) => effect.type === 32)
        .reduce((sum, effect) => {
            const [base, source] = effect.param.split('#').map(Number)
            return sum + previewGrowupMoney(tables, g, trial.systemId, base, source)
        }, 0)
}
