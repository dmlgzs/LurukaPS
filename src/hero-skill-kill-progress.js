import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/hero-skill-kill-policy.json' with { type: 'json' }
import { heroSkillSlots } from './battle.js'
import { readFormationManager, temporaryHeroes } from './trial-actors.js'
import { heroView } from './roster-draft.js'
import { readSkillUseProgress } from './accepted-skill-use.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    maximum = 0xffffffffffffffffn,
    initial = Object.freeze({ version: 1, revision: 0, counts: Object.freeze({ 4: '0' }) }),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[hero-skill-kill] ' + JSON.stringify({ reason, action: 'preserve-hp-skip-unproven-statistic' }))
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.origin === 'LOCAL' &&
        policy.enabled === true &&
        policy.officiallyVerified === false &&
        policy.condition === 13091 &&
        JSON.stringify(policy.slots) === '[4]' &&
        policy.source === 'accepted-negative-hurt-positive-enemy-hp-to-zero' &&
        policy.skill === 'reported-damage-skill-uniquely-bound-to-current-equipped-slot' &&
        policy.actors === 'active-formation-heroes-including-active-trials' &&
        policy.history === 'new-accepted-final-blows-only'
    )
}
function progress(state) {
    const root = readSkillUseProgress(state, 'heroSkillKillProgress', initial, diagnose)
    if (!root) return null
    if (!Number.isSafeInteger(root.revision) || root.revision < 0) {
        diagnose('invalid-committed-revision')
        return null
    }
    return root
}
export function heroSkillKillRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 13091 &&
        policy.slots.includes(tokens[1]) &&
        tokens[2] > 0 &&
        tables.find('common_condition', 13091)?.name === 'HeroSkillKillEnemy'
    )
}
export function heroSkillKillValue(tables, state, tokens) {
    if (!heroSkillKillRule(tables, tokens)) return null
    const root = progress(state)
    if (!root) return null
    const n = BigInt(root.counts[tokens[1]] ?? '0')
    return Number(n > 0xffffffffn ? 0xffffffffn : n)
}
// This producer is called only from the accepted enemy HP transition. Skill
// starts, raw cur_hp, scripted StoryKill and owner/pet associations cannot
// manufacture the final-blow actor or replace a missing damage skill ID.
export function recordAcceptedHeroSkillKill(c, { definition, hurt, previousHp, hp }) {
    if (
        !enabled() ||
        c.state.sharedTeamRun ||
        c.state.combat?.npcDuel ||
        definition?.npc_duel ||
        c.state.combat?.map_id !== c.state.world.map_id ||
        !(previousHp > 0 && hp === 0) ||
        !hurt ||
        !Number.isSafeInteger(hurt.hp_change) ||
        hurt.hp_change >= 0 ||
        !uint(hurt.skill_id) ||
        !hurt.skill_id
    )
        return false
    try {
        const pack = c.tables.find('enemy_pack', definition?.pack_id)
        if (!pack || pack.ECampType === 2 || (pack.enemyId || pack.id) !== definition.config_id) return false
        const manager = readFormationManager(c.state),
            formation = manager?.groups.find((g) => g.id === manager.cur_group)
        if (!formation?.heros.some((slot) => slot.hero_id === hurt.from_id)) return false
        const candidates = [...heroView(c.state), ...temporaryHeroes(c.state)].filter(
            (hero) => hero.guid === hurt.from_id,
        )
        if (candidates.length !== 1) return false
        const slots = heroSkillSlots(c.tables, c.state, candidates[0], hurt.skill_id)
        if (slots?.size !== 1) return false
        const slot = [...slots][0]
        if (!policy.slots.includes(slot)) return false
        const saved = progress(c.state)
        if (!saved || saved.revision === Number.MAX_SAFE_INTEGER) return false
        const count = BigInt(saved.counts[slot] ?? '0')
        if (count === maximum) return false
        markAchievementSource(c.state, 'hero-skill-kill')
        c.state.heroSkillKillProgress = {
            ...saved,
            version: 1,
            revision: saved.revision + 1,
            counts: { ...saved.counts, [slot]: String(count + 1n) },
            last: {
                hero_id: hurt.from_id,
                enemy_id: definition.config_id,
                skill_id: hurt.skill_id,
                slot,
                map_id: c.state.world.map_id,
                damage_index: hurt.dmg_inc_id ?? 0,
                time: c.now,
            },
        }
        return true
    } catch {
        diagnose('current-final-blow-source-unavailable')
        return false
    }
}
