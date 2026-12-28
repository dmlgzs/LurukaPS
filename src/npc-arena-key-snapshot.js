import { petView } from './roster-draft.js'
import { npcOriginalPetCost } from './npc-duel-original-cost.js'
import { selectNpcArenaKeyCandidate } from './npc-arena-key-selection.js'

// PetData.SyncNormalPetInfo copies PetbaseInfo.grade; GetPetGrade returns that
// saved number. Arena attributes and the letter-grade rank are different data.
export function savedPetNumericGrade(pet) {
    const value = pet?.grade
    const number =
        typeof value === 'number'
            ? value
            : typeof value === 'string' && /^[0-9]{1,10}$/.test(value)
              ? Number(value)
              : NaN
    return Number.isSafeInteger(number) && number >= 0 && number <= 0xffffffff ? number : null
}

export function snapshotNpcArenaKey(tables, state, infos) {
    const owned = new Map((petView(state) ?? []).map((pet) => [String(pet.guid), pet]))
    const candidates = []
    for (const [formation_index, info] of infos.entries()) {
        const original_cost = npcOriginalPetCost(tables, info.pet_conf_id)
        const rawCost = info.attrs?.attrs.find((attr) => attr.attr_id === 304)?.attr_val
        const arena_cost = Number(rawCost)
        if (original_cost === null || rawCost === undefined || !Number.isSafeInteger(arena_cost) || arena_cost < 0)
            return { schema: 1, status: 'unavailable-cost', source_guid: null, candidates }
        const profile = owned.get(String(info.pet_guid.id ?? info.pet_guid.guid))
        const trial = !!info.pet_guid.is_trial
        // Current SyncTrialPetInfo initializes grade0. This is the local input
        // convention; no claim that an official backend scorer also uses zero.
        const grade = trial ? 0 : profile?.config_id === info.pet_conf_id ? savedPetNumericGrade(profile) : null
        candidates.push({
            source_guid: String(info.pet_guid.guid),
            formation_index,
            original_cost,
            arena_cost,
            grade,
            grade_source: trial ? 'client-trial-initial-zero' : grade === null ? 'missing' : 'saved-PetbaseInfo.grade',
        })
    }
    const selected = selectNpcArenaKeyCandidate(candidates)
    return {
        schema: 1,
        status: selected.kind,
        source_guid: selected.kind === 'selected' ? selected.candidate.source_guid : null,
        candidates,
    }
}
