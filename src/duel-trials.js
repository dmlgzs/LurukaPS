import teaching from '../configs/duel-teaching-trials.json' with { type: 'json' }

// Use a single roster per submission, so old and new trials cannot be
// mixed. Once the course lists the new templates the table owns every slot.
export function duelTrials(tables, duel, entries, grid = false) {
    const ids = String(duel?.kiboList ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    const replacements = duel?.levelType === 2 && teaching.lessons[duel.id]
    const useNew =
        replacements && (entries ? entries.some((p) => p.is_trial && replacements.includes(Number(p.id))) : grid)
    const trials = new Map()
    for (const [index, id] of ids.entries()) {
        const base = tables.find('trial_pet', id)
        const next = useNew && replacements[index]
        if (next) {
            const [previous, species] = teaching.templates[next]
            if (id === previous && base?.trialPet === species) {
                trials.set(next, tables.find('trial_pet', next) ?? { ...base, id: next, trialPetLevel: teaching.level })
                continue
            }
        }
        trials.set(id, base)
    }
    return trials
}

// Before the first grid request login must be readable with the loaded
// tables. Only undo our temporary IDs. Arena GUIDs are slot-based.
export function tableLessonGroup(tables, group) {
    const ids = teaching.lessons[group?.duel_id]
    if (!ids || !group.pet_guids?.some((p) => p.is_trial && ids.includes(Number(p.id)))) return group
    const duel = tables.find('kibo_duel', group.duel_id)
    if (duel?.levelType !== 2) return group
    const native = duelTrials(tables, duel)
    let changed = false
    const pet_guids = group.pet_guids.map((p) => {
        const id = Number(p.id)
        if (!p.is_trial || native.has(id) || !ids.includes(id)) return p
        const [old, species] = teaching.templates[id]
        if (native.get(old)?.trialPet !== species) return p
        changed = true
        return { ...p, id: String(old) }
    })
    return changed ? { ...group, pet_guids } : group
}
