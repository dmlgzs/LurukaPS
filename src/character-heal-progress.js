import policy from '../configs/character-heal-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { heroPublishedSkills } from './battle.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'

const caches = new WeakMap(),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[character-heal] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-statistic' }))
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
            policy.condition === 16068 &&
            policy.conditionName === 'AnaisHeal' &&
            policy.heroId === 112002 &&
            policy.source === 'current-active-hero-and-published-healing-skill' &&
            policy.targets === 'living-active-formation-heroes-including-active-trials' &&
            policy.amount === 'accepted-effective-hp-gain' &&
            policy.history === 'new-accepted-reports-only' &&
            tables.find('common_condition', 16068)?.name === 'AnaisHeal' &&
            tables.find('common_condition', 16068)?.type === 0 &&
            tables.find('hero', 112002)?.isUsable === 1
    } catch {}
    if (!valid) diagnose('current-source-unavailable')
    caches.set(tables, valid)
    return valid
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16068,
    heroId: 112002,
    stateKey: 'characterHealProgress',
    diagnose,
})
export const characterHealRule = progress.rule
export const characterHealValue = progress.value
export const recordCharacterHeal = progress.record

// Instantiated once per report and populated only for a positive, applied HP
// gain. A generic owner/pet relationship is not the healer's identity.
export function characterHealMatcher(c) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return () => false
    let roster, skills
    return (hurt, previousHp, hp) => {
        if (
            !(previousHp > 0 && hp > previousHp) ||
            !(hurt?.hp_change > 0) ||
            !Number.isSafeInteger(hurt.skill_id) ||
            hurt.skill_id <= 0
        )
            return false
        try {
            if (!binding(c.tables)) return false
            if (!roster) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((slot) => slot.hero_id) ?? [])
                roster = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) roster.set(hero.guid, roster.has(hero.guid) ? null : hero)
            }
            const hero = roster.get(hurt.from_id)
            if (!roster.get(hurt.tar_id) || hero?.conf_id !== 112002) return false
            skills ??= new Map()
            if (!skills.has(hero.guid))
                skills.set(hero.guid, new Set(heroPublishedSkills(c.tables, c.state, hero).map((row) => row.skill_id)))
            return skills.get(hero.guid).has(hurt.skill_id)
        } catch {
            diagnose('current-healer-or-skill-unavailable')
            return false
        }
    }
}
