import policy from '../configs/abby-break-policy.json' with { type: 'json' }
import sources from '../configs/abby-break-sources.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { characterBreakObserver } from './character-break-observer.js'
import { heroSkillSlotBindings } from './battle.js'
import { observeArtifactSources } from './source-diagnostics.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'

observeArtifactSources('abby-break-sources', sources.sources)
const caches = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[abby-break] ' + JSON.stringify({ reason, action: 'preserve-break-skip-unproven-statistic' }))
    } catch {}
}
function binding(tables) {
    if (caches.has(tables)) return caches.get(tables)
    let model = null
    try {
        if (
            policy.version === 1 &&
            policy.enabled === true &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.condition === 16063 &&
            policy.conditionName === 'AbbyBreak' &&
            policy.heroId === 107003 &&
            policy.slot === 4 &&
            policy.source === 'equipped-dragon-breath-damage-to-full-server-break' &&
            policy.amount === 'one-per-full-break-edge' &&
            policy.history === 'new-accepted-edges-only' &&
            tables.find('common_condition', policy.condition)?.name === policy.conditionName &&
            tables.find('common_condition', policy.condition)?.type === 0 &&
            tables.find('hero', policy.heroId)?.isUsable === 1 &&
            sources.format === 1 &&
            sources.heroId === policy.heroId &&
            Array.isArray(sources.controls) &&
            sources.controls.length &&
            sources.controls.every(
                (row) =>
                    Number.isSafeInteger(row.skillId) &&
                    row.skillId > 0 &&
                    arenaSkillLogic(tables, row.skillId)?.skillLogicType === 0 &&
                    Array.isArray(row.elements) &&
                    row.elements.length &&
                    row.elements.every((id) => Number.isSafeInteger(id) && id > 0),
            )
        )
            model = new Map(sources.controls.map((row) => [row.skillId, new Set(row.elements)]))
    } catch {}
    if (!model) diagnose('current-source-unavailable')
    caches.set(tables, model)
    return model
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16063,
    heroId: 107003,
    stateKey: 'abbyBreakProgress',
    diagnose,
})
export const abbyBreakRule = progress.rule
export const abbyBreakValue = progress.value
export function abbyBreakObserver(c) {
    let slots
    return characterBreakObserver(c, {
        binding,
        progress,
        diagnose,
        heroId: policy.heroId,
        receiptField: 'abbyBreakReceipts',
        accept({ hurt, damage }, hero) {
            const model = binding(c.tables)
            if (
                damage.source !== hero.guid ||
                !model?.get(hurt.skill_id)?.has(damage.config_id) ||
                !model.get(damage.skill)?.has(damage.config_id)
            )
                return false
            slots ??= new Map()
            if (!slots.has(hero.guid)) slots.set(hero.guid, heroSkillSlotBindings(c.tables, c.state, hero))
            return [hurt.skill_id, damage.skill].every((id) => {
                const bound = slots.get(hero.guid).get(id)
                return bound?.size === 1 && bound.has(policy.slot)
            })
        },
    })
}
