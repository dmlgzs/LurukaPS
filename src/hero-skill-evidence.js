import { heroSkillSlotBindings } from './battle.js'
import { activeFormationManager } from './trial-actors.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'

const proofs = new WeakSet(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[hero-skill-source] ' + JSON.stringify({ reason, action: 'skip-unproven-statistic' }))
    } catch {}
}
// Request-local, read-only evidence. Sharing it avoids recomputing an equipped
// layout for multiple counters; no state/hero/request is strongly cached here.
export function acceptedHeroSkillEvidence(c, hero, request, report = diagnose) {
    if (!hero || c.state.sharedTeamRun || c.state.combat?.npcDuel) return null
    try {
        const manager = activeFormationManager(c.state),
            formation = manager?.groups.find((g) => g.id === manager.cur_group)
        if (!formation?.heros.some((slot) => slot.hero_id === hero.guid)) return null
        const bindings = heroSkillSlotBindings(c.tables, c.state, hero).get(request.skill?.skill_id)
        if (!bindings?.size || (request.skill.slot && !bindings.has(request.skill.slot))) return null
        const raw = arenaSkillLogic(c.tables, request.skill.skill_id)?.skillTag
        if (typeof raw !== 'string' || !/^(0|[1-9]\d*)(\|(0|[1-9]\d*))*$/.test(raw)) {
            report('current-skill-tags-unavailable')
            return null
        }
        const tags = [...new Set(raw.split('|').map(Number))]
        if (!tags.every(uint)) {
            report('current-skill-tags-malformed')
            return null
        }
        const proof = Object.freeze({ state: c.state, hero, request, tags: Object.freeze(tags) })
        proofs.add(proof)
        return proof
    } catch {
        report('current-cast-source-unavailable')
        return null
    }
}
export function matchesHeroSkillEvidence(proof, c, hero, request) {
    return proofs.has(proof) && proof.state === c.state && proof.hero === hero && proof.request === request
}
