import { configuredLaborGrade } from './pet-labor.js'
import { petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import { gridPosition } from './home-grid.js'

export const farmWorkSlots = new Map([
    [1001, 'plant_pet'],
    [1002, 'water_pet'],
    [1003, 'harvest_pet'],
])
const capacityBySlot = new Map([...farmWorkSlots].map(([id, name]) => [name, id]))
const capacities = new WeakMap()
export function farmCapacity(tables, id) {
    let index = capacities.get(tables)
    if (!index) {
        index = new Map(tables.get('home_labor_capacity').map((row) => [row.laborCapacityId, row]))
        capacities.set(tables, index)
    }
    return index.get(id)
}
export function hasFarmLabor(tables, pet, capacity) {
    return (
        !!capacity &&
        Array.isArray(pet?.labor_infos) &&
        pet.labor_infos.some(
            (info) => info?.labor_id === capacity.laborType && configuredLaborGrade(tables, info.labor_grade),
        )
    )
}
// Match the same assignment for online requests, background actions and
// billing. Keep pause handling separate so a paused worker can eat and resume.
export function matchesFarmWorker(tables, house, capacity, pet) {
    return (
        pet?.work_status === 5 &&
        pet.work_build === house.guid &&
        pet.capacity_id === capacity &&
        hasFarmLabor(tables, pet, farmCapacity(tables, capacity))
    )
}

// Prefer the nearest eligible worker. Tired workers still work unless paused.
export function farmWorkCandidates(tables, state, field, slot) {
    if (!field?.locate) return []
    const capacity = capacityBySlot.get(slot)
    if (!capacity) return []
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
        if (!matchesFarmWorker(tables, house, capacity, pet) || pet.work_pause) continue
        const pos = gridPosition(house.locate.anchor)
        candidates.push({ house, pet, distance: (pos.x - target.x) ** 2 + (pos.y - target.y) ** 2 })
    }
    return candidates.sort((a, b) => a.distance - b.distance || a.house.guid - b.house.guid)
}
export const findFarmWork = (tables, state, field, slot) => farmWorkCandidates(tables, state, field, slot)[0] ?? null
