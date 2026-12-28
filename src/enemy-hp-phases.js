import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Current SetMultipleHpInfo0600fb3b: split the float32 base, truncate the
// first N-1 shares, and assign the integer remainder to the last phase.
export function enemyHpPhases(rawHp, weights, total = Math.trunc(rawHp)) {
    const parts = String(weights ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    if (parts.length <= 1) return undefined
    ensure(
        parts.every((n) => Number.isSafeInteger(n) && n > 0),
        'Invalid enemy HP phase weights',
        ErrorCode.GameConfig,
    )
    const sum = parts.reduce((a, b) => a + b, 0)
    ensure(
        Number.isSafeInteger(sum) && total > 0 && total <= 0xffffffff,
        'Invalid enemy phase HP total',
        ErrorCode.GameConfig,
    )
    let remaining = total
    const phases = parts.map((weight, index) => {
        const hp =
            index === parts.length - 1
                ? remaining
                : Math.trunc(Math.fround(Math.fround(rawHp) * Math.fround(Math.fround(weight) / Math.fround(sum))))
        remaining -= hp
        return hp
    })
    ensure(
        phases.every((hp) => Number.isSafeInteger(hp) && hp > 0),
        'Invalid enemy phase HP allocation',
        ErrorCode.GameConfig,
    )
    return phases
}

// Internal HP remains aggregate: capture ratios/statistics and old accepted
// deaths retain their meaning. Only active client vitals are phase-local.
export function enemyHpView(definition, hp) {
    const phases = definition?.hp_phases
    if (!phases) return { hp, max_hp: definition?.max_hp }
    ensure(
        Array.isArray(phases) &&
            phases.length > 1 &&
            phases.every((n) => Number.isSafeInteger(n) && n > 0) &&
            phases.reduce((a, b) => a + b, 0) === definition.max_hp &&
            Number.isSafeInteger(hp) &&
            hp >= 0 &&
            hp <= definition.max_hp,
        'Invalid aggregate enemy phase HP',
        ErrorCode.GameConfig,
    )
    let future = definition.max_hp
    for (let phase = 0; phase < phases.length; phase++) {
        future -= phases[phase]
        if (hp > future || phase === phases.length - 1) return { phase, hp: hp - future, max_hp: phases[phase], future }
    }
}

export function changeEnemyHp(definition, previous, delta) {
    if (previous === 0) return 0
    const view = enemyHpView(definition, previous)
    // Reported hp_change is the actual loss, not raw overkill. Never spill a
    // large loss into the next bar or heal an already completed phase.
    return definition.hp_phases
        ? view.future + Math.max(0, Math.min(view.max_hp, view.hp + delta))
        : Math.max(0, Math.min(definition.max_hp, previous + delta))
}
