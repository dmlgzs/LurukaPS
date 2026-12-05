import policy from '../configs/hero-skill-use-policy.json' with { type: 'json' }
import { heroSkillSlotBindings } from './battle.js'
import { activeFormationManager } from './trial-actors.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'

const uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    empty = Object.freeze({ version: 1, counts: Object.freeze({ 3: '0', 4: '0' }) }),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[hero-skill-use] ' + JSON.stringify({ reason, action: 'skip-unproven-statistic' }))
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.model === 'accepted-equipped-start-with-native-counter' &&
        JSON.stringify(policy.slots) === '[3,4]' &&
        policy.actors === 'active-formation-heroes-including-active-trials' &&
        policy.dedup === 'per-actor-native-counter-high-water-per-scene-entry' &&
        policy.history === 'new-accepted-starts-only'
    )
}
function progress(state) {
    return readSkillUseProgress(state, 'heroSkillUseProgress', empty, diagnose)
}
export function heroSkillUseRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13090 &&
        policy.slots.includes(tokens[1]) &&
        tokens[2] > 0 &&
        tables.find('common_condition', 13090)?.name === 'HeroSkill'
    )
}
export function heroSkillUseValue(tables, state, tokens) {
    if (!heroSkillUseRule(tables, tokens)) return null
    const saved = progress(state)
    if (!saved) return null
    const n = BigInt(saved.counts[tokens[1]] ?? '0')
    return Number(n > 0xffffffffn ? 0xffffffffn : n)
}
// Called only after the ordinary SkillStart handler accepted this actor/start.
// Reuse its actual equipped layout; the native sender does not populate slot.
export function recordAcceptedHeroSkill(c, hero, request) {
    if (!enabled() || !hero || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const manager = activeFormationManager(c.state),
        formation = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!formation?.heros.some((h) => h.hero_id === hero.guid)) return false
    try {
        const bindings = heroSkillSlotBindings(c.tables, c.state, hero).get(request.skill.skill_id),
            slots = [...(bindings ?? [])].filter((slot) => policy.slots.includes(slot))
        if (slots.length !== 1) return false
        const slot = slots[0]
        if (request.skill.slot && request.skill.slot !== slot) return false
        return countAcceptedSkillUse(c, {
            field: 'heroSkillUseProgress',
            actor: hero.guid,
            request,
            slot,
            readProgress: () => progress(c.state),
            diagnose,
        })
    } catch {
        diagnose('current-cast-source-unavailable')
        return false
    }
}
