import policy from '../configs/hero-skill-use-policy.json' with { type: 'json' }
import { heroSkillSlotBindings } from './battle.js'
import { activeFormationManager } from './trial-actors.js'
import { currentBulletSourceScope, sameBulletSourceScope } from './bullet-source-scope.js'

const maximum = (1n << 64n) - 1n,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    empty = Object.freeze({ version: 1, counts: Object.freeze({ 3: '0', 4: '0' }) }),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[hero-skill-use] ' + JSON.stringify({ reason, action: 'skip-unproven-statistic' }))
    } catch {}
}
function u64(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null
    const text = String(value ?? '')
    if (!/^(0|[1-9]\d*)$/.test(text)) return null
    const n = BigInt(text)
    return n <= maximum ? n : null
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
    const saved = state.heroSkillUseProgress
    if (saved === undefined) return empty
    if (
        !object(saved) ||
        saved.version !== 1 ||
        !object(saved.counts) ||
        !Object.entries(saved.counts).every(
            ([k, v]) => /^[1-9]\d*$/.test(k) && typeof v === 'string' && u64(v) !== null,
        )
    ) {
        diagnose('invalid-committed-counts')
        return null
    }
    return saved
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
        const index = u64(request.verify_info?.battle_index),
            time = u64(request.op_time),
            verifyTime = u64(request.verify_info?.op_time)
        if (index === null || time === null || time === 0n || verifyTime !== time || index >> 32n !== BigInt(c.id)) {
            diagnose('missing-or-foreign-native-cast-identity')
            return false
        }
        const counter = Number(index & 0xffffffffn)
        if (!(counter > 0 && counter < 0x7fffffff)) {
            diagnose('unsupported-native-counter')
            return false
        }
        const saved = progress(c.state)
        if (!saved) return false
        const scope = currentBulletSourceScope(c),
            same = sameBulletSourceScope(saved.scope, scope)
        if (same && !object(saved.markers)) {
            diagnose('invalid-current-entry-markers')
            return false
        }
        const marker = same ? saved.markers[hero.guid] : undefined
        if (marker !== undefined) {
            if (
                !object(marker) ||
                !uint(marker.counter) ||
                !marker.counter ||
                marker.counter >= 0x7fffffff ||
                u64(marker.op_time) === null
            ) {
                diagnose('invalid-current-cast-marker')
                return false
            }
            if (counter <= marker.counter) {
                if (counter < marker.counter && time > BigInt(marker.op_time))
                    diagnose('recycled-or-late-counter-without-new-entry')
                return false
            }
        }
        const previous = BigInt(saved.counts[slot] ?? '0'),
            next = previous < maximum ? previous + 1n : previous
        c.state.heroSkillUseProgress = {
            ...saved,
            version: 1,
            counts: { ...saved.counts, [slot]: String(next) },
            scope,
            markers: { ...(same ? saved.markers : {}), [hero.guid]: { counter, op_time: String(time) } },
        }
        return next !== previous
    } catch {
        diagnose('current-cast-source-unavailable')
        return false
    }
}
