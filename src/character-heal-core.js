import { createCharacterAmountProgress } from './character-amount-progress.js'
import { heroPublishedSkills, heroSkillSlotBindings } from './battle.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'

const warned = new Set()
function diagnose(condition, reason) {
    const key = condition + ':' + reason
    if (warned.has(key)) return
    warned.add(key)
    try {
        console.warn(
            '[character-heal] ' + JSON.stringify({ condition, reason, action: 'preserve-hp-skip-unproven-statistic' }),
        )
    } catch {}
}
export function createCharacterHealingSource(policy, definition) {
    const cache = new WeakMap(),
        { condition, conditionName, heroId, stateKey, sourceKey, source, slots = [] } = definition
    function binding(tables) {
        if (cache.has(tables)) return cache.get(tables)
        let valid = false
        try {
            valid =
                policy.version === 1 &&
                policy.origin === 'LOCAL' &&
                policy.enabled === true &&
                policy.officiallyVerified === false &&
                policy.condition === condition &&
                policy.conditionName === conditionName &&
                policy.heroId === heroId &&
                policy.source === source &&
                JSON.stringify(policy.slots ?? []) === JSON.stringify(slots) &&
                policy.targets === 'living-active-formation-heroes-including-active-trials' &&
                policy.amount === 'accepted-effective-hp-gain' &&
                policy.history === 'new-accepted-reports-only' &&
                tables.find('common_condition', condition)?.name === conditionName &&
                tables.find('common_condition', condition)?.type === 0 &&
                tables.find('hero', heroId)?.isUsable === 1
        } catch {}
        if (!valid) diagnose(condition, 'current-source-unavailable')
        cache.set(tables, valid)
        return valid
    }
    return Object.freeze({
        condition,
        heroId,
        stateKey,
        sourceKey,
        slots,
        binding,
        ...createCharacterAmountProgress({
            binding,
            condition,
            heroId,
            stateKey,
            diagnose: (reason) => diagnose(condition, reason),
        }),
    })
}

// Per-report indexes are built only after actual positive HP gain. Both
// current programs have distinct hero IDs; pets never impersonate a healer.
export function characterHealingSourceMatcher(c, programs) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return () => 0
    let roster, skills, slots, byHero
    return (hurt, previousHp, hp) => {
        if (
            !(previousHp > 0 && hp > previousHp) ||
            !(hurt?.hp_change > 0) ||
            !Number.isSafeInteger(hurt.skill_id) ||
            hurt.skill_id <= 0
        )
            return 0
        try {
            if (!byHero) {
                byHero = new Map()
                for (const program of programs) if (program.binding(c.tables)) byHero.set(program.heroId, program)
            }
            if (!roster) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((slot) => slot.hero_id) ?? [])
                roster = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) roster.set(hero.guid, roster.has(hero.guid) ? null : hero)
            }
            const hero = roster.get(hurt.from_id),
                program = byHero.get(hero?.conf_id)
            if (!roster.get(hurt.tar_id) || !program) return 0
            if (program.slots.length) {
                slots ??= new Map()
                if (!slots.has(hero.guid)) slots.set(hero.guid, heroSkillSlotBindings(c.tables, c.state, hero))
                const bindings = slots.get(hero.guid).get(hurt.skill_id)
                return bindings?.size === 1 && program.slots.includes([...bindings][0]) ? program.condition : 0
            }
            skills ??= new Map()
            if (!skills.has(hero.guid))
                skills.set(hero.guid, new Set(heroPublishedSkills(c.tables, c.state, hero).map((row) => row.skill_id)))
            return skills.get(hero.guid).has(hurt.skill_id) ? program.condition : 0
        } catch {
            diagnose(0, 'current-healer-or-skill-unavailable')
            return 0
        }
    }
}
