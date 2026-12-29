import { configuredLaborGrade } from './pet-labor.js'
// ModuleStationInfo.TryGetPreviewCandidate uses home size and the best
// matching grade. Cache the table side only, never a pet's live profile.
const rules = new WeakMap()
function stationRule(station) {
    let rule = rules.get(station)
    if (!rule) {
        const ids = (text) =>
            String(text ?? '')
                .split('|')
                .filter(Boolean)
                .map(Number)
        rule = { labor: ids(station.laborType), sizes: ids(station.petSize) }
        rules.set(station, rule)
    }
    return rule
}
export function stationLaborGrade(tables, station, pet) {
    if (!station || !Array.isArray(pet?.labor_infos)) return 0
    const { labor } = stationRule(station)
    let grade = 0
    for (const info of pet.labor_infos)
        if (
            info &&
            labor.includes(info.labor_id) &&
            info.labor_grade > grade &&
            configuredLaborGrade(tables, info.labor_grade)
        )
            grade = info.labor_grade
    return grade
}
export function stationSizeAllowed(station, size) {
    return !!station && stationRule(station).sizes.includes(size)
}
export function stationCandidateGrade(tables, station, pet) {
    if (!pet || !stationSizeAllowed(station, tables.find('pet_home_talent', pet.config_id)?.sizeType)) return 0
    return stationLaborGrade(tables, station, pet)
}
// Some older production helpers lack capacity_id. The actual station
// and the pet's compatible labor and size still identify their duty.
export function canAssistProduction(tables, station, pet) {
    return (
        !!pet &&
        !!station &&
        (!pet.capacity_id || pet.capacity_id === station.petHomeAttribute) &&
        stationCandidateGrade(tables, station, pet) > 0
    )
}
export function collectionWorkerGrade(tables, station, build, pet) {
    if (
        !pet ||
        !station ||
        pet.work_build !== build.guid ||
        ![1, 2].includes(pet.work_status) ||
        pet.capacity_id !== station.petCapacity
    )
        return 0
    return stationCandidateGrade(tables, station, pet)
}
