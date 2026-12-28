import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { gridPosition } from './home-grid.js'

export const farmWorkSlots = new Map([
    [1001, 'plant_pet'],
    [1002, 'water_pet'],
    [1003, 'harvest_pet'],
])
const capacityBySlot = new Map([...farmWorkSlots].map(([id, name]) => [name, id]))
// Prefer the nearest eligible worker. Tired workers still work unless paused.
export function farmWorkCandidates(tables, state, field, slot) {
    if (!field?.locate) return []
    const capacity = capacityBySlot.get(slot)
    if (!capacity) return []
    const labor = tables.get('home_labor_capacity').find((row) => row.laborCapacityId === capacity)?.laborType
    const target = gridPosition(field.locate.anchor)
    const candidates = []
    let roster
    for (const house of state.home?.builds ?? []) {
        const info = house.auto_info,
            guid = info?.[slot]
        if (
            !guid ||
            guid === '0' ||
            !house.locate ||
            house.status !== 1 ||
            (info.block_id && info.block_id !== field.locate.block_id)
        )
            continue
        roster ??= petView(state) ?? []
        const pet = findActor(roster, guid)
        if (
            pet?.work_status !== 5 ||
            pet.work_build !== house.guid ||
            pet.capacity_id !== capacity ||
            pet.work_pause ||
            !pet.labor_infos?.some((row) => row.labor_id === labor && row.labor_grade > 0)
        )
            continue
        const pos = gridPosition(house.locate.anchor)
        candidates.push({ house, pet, distance: (pos.x - target.x) ** 2 + (pos.y - target.y) ** 2 })
    }
    return candidates.sort((a, b) => a.distance - b.distance || a.house.guid - b.house.guid)
}
export const findFarmWork = (tables, state, field, slot) => farmWorkCandidates(tables, state, field, slot)[0] ?? null
