import catalog from '../configs/current-cult-team-copies.json' with { type: 'json' }

// This closure follows actual UObjectId asset references from current ability
// roots. Unrelated embedded objects sharing an integer ID are not selected.
export function cultAbilityMetadata(id) {
    const row = catalog.elements[id]
    return row ? { status: 'resolved', id, ...row } : { status: 'unavailable', id }
}

export function cultAbilityInjection(parentId, childId) {
    return (
        !!catalog.elements[childId] &&
        !!catalog.elements[parentId]?.injections.some(
            (edge) => edge.status === 'resolved' && edge.config_id === childId,
        )
    )
}

export function cultAbilityCopyTarget(id, hero) {
    const tags = catalog.elements[id]?.team_tags ?? []
    return tags.includes(1000) || tags.includes(hero ? 1001 : 1002)
}
