import policy from '../configs/pengpeng-hit-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { currentServerDamageElement } from './combat-break.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { heroPublishedSkills } from './battle.js'

const caches = new WeakMap(),
    warned = new Set(),
    damageElements = new Set(Array.isArray(policy.damageElements) ? policy.damageElements : [])
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[pengpeng-hit] ' + JSON.stringify({ reason, action: 'preserve-hit-skip-unproven-statistic' }))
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
            policy.condition === 16061 &&
            policy.conditionName === 'PengpengHit' &&
            policy.heroId === 101007 &&
            policy.skillId === 10100704 &&
            Array.isArray(policy.damageElements) &&
            policy.damageElements.length > 0 &&
            policy.damageElements.length === damageElements.size &&
            policy.damageElements.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff) &&
            policy.source === 'current-fourth-normal-stage-correlated-damage-hit' &&
            policy.actors === 'active-formation-heroes-including-active-trials' &&
            policy.amount === 'one-per-accepted-native-hit-on-live-hostile-target' &&
            policy.history === 'new-accepted-reports-only' &&
            tables.find('common_condition', 16061)?.name === 'PengpengHit' &&
            tables.find('common_condition', 16061)?.type === 0 &&
            tables.find('hero', 101007)?.isUsable === 1 &&
            tables.find('skill', policy.skillId)?.parentSkill === tables.find('hero', 101007)?.attackSkill &&
            arenaSkillLogic(tables, policy.skillId)?.skillTag === '1'
    } catch {}
    if (!valid) diagnose('current-fourth-stage-source-unavailable')
    caches.set(tables, valid)
    return valid
}
const progress = createCharacterAmountProgress({
    binding,
    condition: 16061,
    heroId: 101007,
    stateKey: 'pengpengHitProgress',
    diagnose,
})
export const pengpengHitRule = progress.rule
export const pengpengHitValue = progress.value
export const pengpengHitCandidate = (hurt) => hurt?.skill_id === policy.skillId

// Called only after ordinary actor/activation admission and the native damage
// receipt gate. One report aggregates once, without a second receipt cache.
export function pengpengHitObserver(c) {
    let amount = 0n,
        heroes,
        published
    function hit(hurt, definition, previousHp) {
        if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
        try {
            if (
                hurt.skill_id !== policy.skillId ||
                !Number.isInteger(hurt.dmg_inc_id) ||
                hurt.dmg_inc_id <= 0 ||
                hurt.dmg_inc_id > 0x7fffffff ||
                !Number.isInteger(hurt.hp_change) ||
                hurt.hp_change > 0 ||
                !(previousHp > 0) ||
                !definition ||
                definition.npc_duel ||
                !binding(c.tables)
            )
                return
            const pack = c.tables.find('enemy_pack', definition.pack_id)
            if (
                !pack ||
                pack.ECampType === 2 ||
                pack.specialCreateType === 1 ||
                (pack.enemyId || pack.id) !== definition.config_id
            )
                return
            const matched = currentServerDamageElement(c, hurt, 1),
                record = matched?.record
            if (
                !record ||
                !damageElements.has(record.config_id) ||
                record.skill !== policy.skillId ||
                record.source !== hurt.from_id ||
                record.attacker !== hurt.from_id
            ) {
                diagnose('current-hit-element-or-skill-not-proven')
                return
            }
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
                published = new Map()
            }
            const hero = heroes.get(hurt.from_id)
            if (hero?.conf_id !== policy.heroId) return
            if (!published.has(hero.guid))
                published.set(
                    hero.guid,
                    heroPublishedSkills(c.tables, c.state, hero).some((row) => row.skill_id === policy.skillId),
                )
            if (!published.get(hero.guid)) return
            amount++
        } catch {
            diagnose('current-hit-provenance-unavailable')
        }
    }
    return { hit, finish: () => amount > 0n && progress.record(c, amount) }
}
