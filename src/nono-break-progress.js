import policy from '../configs/nono-break-policy.json' with { type: 'json' }
import { createCharacterAmountProgress } from './character-amount-progress.js'
import { matchesAcceptedHurtBreakEdge } from './combat-break.js'
import { heroSkillSlotBindings } from './battle.js'
import { activeFormationManager, temporaryHeroes } from './trial-actors.js'
import { boundedSet } from './combat-state.js'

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
    let amount = 0n,
        receipts,
        heroes,
        slots
    function edge(value) {
        if (!value || c.state.sharedTeamRun || c.state.combat?.npcDuel) return
        try {
            if (!binding(c.tables) || !matchesAcceptedHurtBreakEdge(c, value)) return
            const hurt = value.hurt,
                definition = c.state.combat.entities[value.id],
                pack = c.tables.find('enemy_pack', definition?.pack_id)
            if (
                !pack ||
                pack.ECampType === 2 ||
                pack.specialCreateType === 1 ||
                (pack.enemyId || pack.id) !== definition.config_id ||
                !Number.isSafeInteger(hurt.skill_id) ||
                hurt.skill_id <= 0
            )
                return
            if (!heroes) {
                const manager = activeFormationManager(c.state),
                    group = manager?.groups.find((g) => g.id === manager.cur_group),
                    ids = new Set(group?.heros.map((row) => row.hero_id) ?? [])
                heroes = new Map()
                for (const hero of [...c.state.player.heros_info.heros, ...temporaryHeroes(c.state)])
                    if (ids.has(hero.guid)) heroes.set(hero.guid, heroes.has(hero.guid) ? null : hero)
            }
            const hero = heroes.get(hurt.from_id)
            if (hero?.conf_id !== policy.heroId) return
            slots ??= new Map()
            if (!slots.has(hero.guid)) slots.set(hero.guid, heroSkillSlotBindings(c.tables, c.state, hero))
            const bound = slots.get(hero.guid).get(hurt.skill_id)
            if (bound?.size !== 1 || !bound.has(2)) return
            if (!receipts) {
                const saved = c.state.combat.nonoBreakReceipts
                if (
                    saved !== undefined &&
                    (!saved ||
                        typeof saved !== 'object' ||
                        Array.isArray(saved) ||
                        Object.keys(saved).length > 512 ||
                        !Object.values(saved).every((v) => typeof v === 'string' && v.length <= 160))
                ) {
                    diagnose('invalid-current-receipts')
                    return
                }
                receipts = { ...saved }
            }
            const key = `${c.state.combat.runtimeEpoch}:${value.next.generation}:${value.next.start_ms}`
            if (receipts[value.id] === key) return
            boundedSet(receipts, value.id, key, 512)
            amount++
        } catch {
            diagnose('current-break-attribution-unavailable')
        }
    }
    function finish() {
        if (amount && progress.record(c, amount)) c.state.combat.nonoBreakReceipts = receipts
    }
    return { edge, finish }
}
