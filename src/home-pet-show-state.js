import { editPets } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

export function displayedPetGuid(build) {
    ensure(
        build && typeof build === 'object' && !Array.isArray(build),
        'Saved display building is malformed',
        ErrorCode.GameConfig,
    )
    const info = build.pet_show_info
    ensure(
        info === undefined || (info && typeof info === 'object' && !Array.isArray(info)),
        'Saved pet display data is malformed',
        ErrorCode.GameConfig,
    )
    const value = info?.pet_guid ?? '0',
        text = String(value)
    ensure(
        (typeof value !== 'number' || Number.isSafeInteger(value)) &&
            /^(0|[1-9]\d*)$/.test(text) &&
            BigInt(text) <= 0xffffffffffffffffn,
        'Saved display pet identity is malformed',
        ErrorCode.GameConfig,
    )
    return text
}

// Relationship cleanup only. The caller owns its normal revision increments
// and publishes placed building changes before a removal or handover ACK.
export function clearPetShowBindings(state, guids) {
    const ids = new Set(guids.map(String)),
        builds = [],
        pets = []
    const placed = state.home?.builds ?? [],
        stored = state.home?.storedBuilds ?? []
    ensure(
        Array.isArray(placed) && Array.isArray(stored),
        'Saved display building lists are malformed',
        ErrorCode.GameConfig,
    )
    for (const build of [...placed, ...stored]) {
        const guid = displayedPetGuid(build)
        if (guid === '0' || !ids.has(guid)) continue
        build.pet_show_info = { ...build.pet_show_info, pet_guid: '0' }
        builds.push(build)
    }
    editPets(
        state,
        (pet) => ids.has(String(pet.guid)) && pet.show_build_guid > 0,
        (pet) => {
            pet.show_build_guid = 0
            pets.push(pet)
        },
    )
    return { builds, pets, changed: !!(builds.length || pets.length) }
}
export function detachDisplayedPet(c, guid) {
    return detachDisplayedPets(c, [guid])
}
export function detachDisplayedPets(c, guids) {
    const result = clearPetShowBindings(c.state, guids),
        placed = result.builds.filter((build) => c.state.home.builds.includes(build))
    if (placed.length) c.pushBefore('CSProtoHomeSync', { home_builds: placed })
    return result.changed
}
