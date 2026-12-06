import policy from '../configs/hero-skill-use-policy.json' with { type: 'json' }
import { heroSkillSlotBindings } from './battle.js'
import { activeFormationManager } from './trial-actors.js'
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'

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
        policy.model === 'accepted-equipped-start-with-native-counter-and-current-logic-tags' &&
        JSON.stringify(policy.tags) === '[3,4,8,22]' &&
        policy.tagSource === 'current-skillsub-logic-skillTag-by-skillId' &&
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
        policy.tags.includes(tokens[1]) &&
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
// The condition parameters are ESkillTagType, not ESkillSlotType. Reuse the
// equipped layout for ownership, then the actual current logic row for tags.
export function recordAcceptedHeroSkill(c, hero, request) {
    if (!enabled() || !hero || c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const manager = activeFormationManager(c.state),
        formation = manager?.groups.find((g) => g.id === manager.cur_group)
    if (!formation?.heros.some((h) => h.hero_id === hero.guid)) return false
    try {
        const bindings = heroSkillSlotBindings(c.tables, c.state, hero).get(request.skill.skill_id)
        if (!bindings?.size || (request.skill.slot && !bindings.has(request.skill.slot))) return false
        const raw = arenaSkillLogic(c.tables, request.skill.skill_id)?.skillTag
        if (typeof raw !== 'string' || !/^(0|[1-9]\d*)(\|(0|[1-9]\d*))*$/.test(raw)) {
            diagnose('current-skill-tags-unavailable')
            return false
        }
        const tags = [...new Set(raw.split('|').map(Number))]
        if (!tags.every(uint)) {
            diagnose('current-skill-tags-malformed')
            return false
        }
        const categories = tags.filter((tag) => policy.tags.includes(tag))
        if (!categories.length) return false
        return countAcceptedSkillUse(c, {
            field: 'heroSkillUseProgress',
            actor: hero.guid,
            request,
            slots: categories,
            readProgress: () => progress(c.state),
            diagnose,
        })
    } catch {
        diagnose('current-cast-source-unavailable')
        return false
    }
}
