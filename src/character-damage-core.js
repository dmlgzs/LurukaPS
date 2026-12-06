import { registeredWorldSummonChain } from './damage-owner.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { createCharacterAmountProgress } from './character-amount-progress.js'

const warned = new Set()
function diagnose(condition, reason) {
    const key = condition + ':' + reason
    if (warned.has(key)) return
    warned.add(key)
    try {
        console.warn(
            '[character-damage] ' +
                JSON.stringify({ condition, reason, action: 'preserve-hp-skip-unproven-statistic' }),
        )
    } catch {}
}

// Keep each existing ledger's identity and shape. Sharing arithmetic and the
// source matcher does not migrate historical data between characters.
export function createCharacterDamageSource(policy, definition) {
    const availability = new WeakMap(),
        { condition, conditionName, heroId, stateKey, sourceKey } = definition
    function binding(tables) {
        if (availability.has(tables)) return availability.get(tables)
        let anchor = null
        try {
            const valid =
                policy.enabled === true &&
                policy.version === 1 &&
                policy.origin === 'LOCAL' &&
                policy.officiallyVerified === false &&
                policy.condition === condition &&
                policy.heroId === heroId &&
                policy.conditionName === conditionName &&
                policy.source === definition.source &&
                JSON.stringify(policy.anchorTypes) === JSON.stringify(definition.anchorTypes) &&
                JSON.stringify(policy.chainTypes) === '[1,2,3]' &&
                policy.actors === 'active-formation-heroes-including-active-trials' &&
                policy.amount === 'accepted-effective-hostile-hp-loss' &&
                policy.history === 'new-accepted-reports-only' &&
                tables.find('common_condition', condition)?.name === conditionName &&
                tables.find('common_condition', condition)?.type === 0 &&
                tables.find('hero', heroId)?.isUsable === 1
            if (valid)
                anchor = definition.resolveAnchor
                    ? definition.resolveAnchor(tables, policy)
                    : (nodes) => nodes.some((node) => policy.anchorTypes.includes(node.type))
        } catch {
            diagnose(condition, 'current-source-binding-unavailable')
        }
        if (typeof anchor !== 'function') {
            diagnose(condition, 'unsupported-or-ambiguous-source-model')
            anchor = null
        }
        availability.set(tables, anchor)
        return anchor
    }
    const { rule, value, record } = createCharacterAmountProgress({
        binding,
        condition,
        heroId,
        stateKey,
        diagnose: (reason) => diagnose(condition, reason),
    })
    return Object.freeze({ condition, heroId, stateKey, sourceKey, binding, rule, value, record })
}

// Both current sources are disjoint by hero. Resolve the live creator chain
// and active roster only once per hurt, rather than once per achievement.
export function characterDamageSourceMatcher(c, programs) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return () => 0
    let heroes, byHero
    return (source) => {
        try {
            const chain = registeredWorldSummonChain(c, source)
            if (
                !chain ||
                chain.nodes.some((node) => ![1, 2, 3].includes(node.type)) ||
                !chain.nodes.some((node) => node.type === 1 || node.type === 2)
            )
                return 0
            for (const node of chain.nodes) {
                if (node.type === 1 && !c.tables.find('enemy', node.configId)) return 0
                if (node.type === 2 && !c.tables.find('battlefield_item', node.configId)) return 0
            }
            if (!byHero) {
                byHero = new Map()
                for (const program of programs) if (program.binding(c.tables)) byHero.set(program.heroId, program)
            }
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((slot) => slot.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero.conf_id)
            }
            const program = byHero.get(heroes.get(chain.owner))
            return program?.binding(c.tables)?.(chain.nodes) ? program.condition : 0
        } catch {
            diagnose(0, 'current-creator-source-unavailable')
            return 0
        }
    }
}
