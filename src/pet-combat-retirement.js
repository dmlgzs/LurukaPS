import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { editStatePath } from './borrowed-state.js'

// A released pet or retired trial instance cannot resume this encounter.
// Ordinary unbinding pauses recovery and must not discard it.
export function detachBattlePets(state, ids) {
    if (!ids.size) return
    const withoutRemoved = (rows) => {
        if (!rows) return
        let next
        for (const id of ids) {
            if (!Object.hasOwn(rows, id)) continue
            next ??= { ...rows }
            delete next[id]
        }
        return next
    }
    const rolls = withoutRemoved(readDraftField(state, 'petSkillRolls'))
    if (rolls) state.petSkillRolls = rolls
    const combat = readDraftBranch(state, 'combat')
    if (!combat) return
    for (const key of [
        'friendlyPets',
        'entities',
        'skills',
        'petPresentation',
        'petSp',
        'energyRemainders',
        'energyNaturalRemainders',
    ]) {
        const next = withoutRemoved(readDraftField(combat, key))
        if (next) editStatePath(state, ['combat'])[key] = next
    }
    const cooldowns = readDraftField(combat, 'heroCooldowns')
    if (!cooldowns) return
    const actors = withoutRemoved(cooldowns.actors)
    const pending = withoutRemoved(cooldowns.pending_charges)
    if (actors || pending)
        editStatePath(state, ['combat']).heroCooldowns = {
            ...cooldowns,
            ...(actors && { actors }),
            ...(pending && { pending_charges: pending }),
        }
}
