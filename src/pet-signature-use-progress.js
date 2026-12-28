import { markAchievementSource } from './dirty-rows.js'
import policy from '../configs/pet-signature-use-policy.json' with { type: 'json' }
import { countAcceptedSkillUse, readSkillUseProgress } from './accepted-skill-use.js'
import { activeFormationManager } from './trial-actors.js'
import { isPetSignatureSkill } from './skills.js'
import { recordPetSignatureWindow } from './pet-signature-window-progress.js'

const field = 'petSignatureUseProgress',
    uint = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 0xffffffff,
    object = (v) => !!v && typeof v === 'object' && !Array.isArray(v),
    warned = new Set()
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn('[pet-signature-use] ' + JSON.stringify({ reason, action: 'retain-known-lower-bound' }))
    } catch {}
}
function enabled() {
    return (
        policy.version === 1 &&
        policy.enabled === true &&
        policy.model === 'accepted-selected-pet-signature-start' &&
        policy.signatureSlot === 206 &&
        policy.actors === 'active-party-or-mounted-pets-including-active-trials' &&
        policy.history === 'seal-qualified-handbook-lower-bound-once'
    )
}
function legacyFloor(state) {
    const source = state.petHandbookCasts
    let total = 0n,
        skipped = 0
    if (source !== undefined) {
        if (!object(source)) skipped++
        else
            for (const [id, count] of Object.entries(source)) {
                if (!/^[1-9]\d*$/.test(id) || !uint(Number(id)) || !uint(count)) {
                    skipped++
                    continue
                }
                total += BigInt(count)
            }
    }
    if (skipped) diagnose('unverifiable-legacy-floor-entries-not-imported')
    return {
        version: 1,
        counts: { 206: String(total) },
        legacy_floor: { source: 'petHandbookCasts', count: String(total), skipped_entries: skipped, lower_bound: true },
    }
}
function progress(state) {
    return readSkillUseProgress(state, field, legacyFloor, diagnose)
}

export function initializePetSignatureUse(state) {
    if (!enabled() || state[field] !== undefined) return false
    // Login cutover precedes later one-way handbook updates, so reports that
    // cannot establish current provenance cannot leak through a moving floor.
    markAchievementSource(state, 'pet-signature-use')
    state[field] = legacyFloor(state)
    return true
}
export function petSignatureUseRule(tables, tokens) {
    return (
        enabled() &&
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens.every(uint) &&
        tokens[0] === 12262 &&
        tokens[1] === 0 &&
        tokens[2] > 0 &&
        tables.find('common_condition', 12262)?.name === 'FightKiboSkill'
    )
}
export function petSignatureUseValue(tables, state, tokens, facts = new Map()) {
    if (!petSignatureUseRule(tables, tokens)) return null
    const key = JSON.stringify(['pet-signature-use', state.player?.basic_info?.id])
    if (!facts.has(key)) {
        const saved = progress(state),
            count = saved && BigInt(saved.counts[206] ?? '0')
        facts.set(key, count === null ? null : Number(count > 0xffffffffn ? 0xffffffffn : count))
    }
    return facts.get(key)
}
export function recordAcceptedPetSignature(c, pet, request) {
    if (!enabled() || !pet || !isPetSignatureSkill(pet, request.skill?.skill_id)) return false
    initializePetSignatureUse(c.state)
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return false
    const manager = activeFormationManager(c.state),
        group = manager?.groups.find((g) => g.id === manager.cur_group),
        bound = group?.heros.some(
            (h) => h.pet_id === pet.guid || (pet.hero_id && pet.hero_id !== '0' && h.hero_id === pet.hero_id),
        )
    if (!bound && c.state.world.mount !== pet.guid) return false
    if (request.skill.slot && request.skill.slot !== policy.signatureSlot) return false
    return countAcceptedSkillUse(c, {
        field,
        actor: pet.guid,
        request,
        slot: 206,
        readProgress: () => progress(c.state),
        diagnose,
        onAccepted: (event) => recordPetSignatureWindow(c, event),
    })
}
