import policy from '../configs/nono-break-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { characterBreakObserver } from './character-break-observer.js'
import { heroSkillSlotBindings } from './battle.js'

const caches = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[nono-break] ' + JSON.stringify({ reason, action: 'preserve-break-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let valid = false
    try {
        valid =
            policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.enabled === true &&
            policy.officiallyVerified === false &&
            policy.condition === 16054 &&
            policy.conditionName === 'NonoSkillBreak' &&
            policy.heroId === 199003 &&
            JSON.stringify(policy.slots) === '[2]' &&
            policy.source === 'accepted-hurt-positive-points-to-full-server-break' &&
            policy.actors === 'active-formation-heroes-including-active-trials' &&
            policy.amount === 'one-per-full-break-edge' &&
            policy.history === 'new-accepted-edges-only' &&
            tables.find('common_condition', 16054)?.name === 'NonoSkillBreak' &&
            tables.find('common_condition', 16054)?.type === 0 &&
            tables.find('hero', 199003)?.isUsable === 1
    } catch {}
    if (!valid) diagnose('current-source-unavailable')
    caches.set(tables, valid)
    return valid
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16054,
    heroId: 199003,
    stateKey: 'nonoBreakProgress',
    diagnose,
})
export const nonoBreakRule = progress.rule
export const nonoBreakValue = progress.value

export function nonoBreakObserver(c) {
    let slots
    return characterBreakObserver(c, {
        binding,
        progress,
        diagnose,
        heroId: policy.heroId,
        receiptField: 'nonoBreakReceipts',
        accept({ hurt }, hero) {
            slots ??= new Map()
            if (!slots.has(hero.guid)) slots.set(hero.guid, heroSkillSlotBindings(c.tables, c.state, hero))
            const bound = slots.get(hero.guid).get(hurt.skill_id)
            return bound?.size === 1 && bound.has(2)
        },
    })
}
