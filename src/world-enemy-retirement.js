import { readDraftField } from './dirty-rows.js'

// Keep frozen and unrelated ledgers borrowed. A period change can retire
// several groups at once, so inspect each dictionary only once per batch.
function discard(owner, field, retired) {
    const rows = readDraftField(owner, field)
    if (!rows) return
    let copy
    for (const key of Object.keys(rows)) {
        if (!retired(key, rows[key])) continue
        copy ??= { ...rows }
        delete copy[key]
    }
    if (copy) owner[field] = copy
}

// Only remove state belonging to the previous actors. Combat report receipts,
// successful captures and permanent pets outlive individual world spawns.
export function retireWorldEnemyActors(state, battle, retired, { removeCreatedEffects = false } = {}) {
    discard(battle, 'skills', (id, row) => retired(id) || retired(row?.unit_id))
    discard(battle, 'bullets', (_, row) => retired(row?.unit_id))
    discard(
        battle,
        'elements',
        (_, row) => retired(row?.tar_id) || (removeCreatedEffects && retired(row?.buff?.creator_id)),
    )
    discard(battle, 'skillEffects', (_, row) => retired(row?.uuid))
    for (const field of [
        'shields',
        'serverBreaks',
        'serverBreakCounts',
        'serverBreakLocks',
        'breakValues',
        'breakCombines',
        'energyRemainders',
        'energyNaturalRemainders',
        'monsterScenes',
        'habitatRelationScopes',
    ])
        discard(battle, field, retired)
    discard(
        state,
        'petCatchPreviews',
        (id, row) => retired(id) && (row?.map_id === undefined || row.map_id === state.world.map_id),
    )
}
