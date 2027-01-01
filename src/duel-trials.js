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
