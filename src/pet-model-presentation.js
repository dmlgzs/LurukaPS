import { petView } from './roster-draft.js'
import { catalogIds } from './catalog-ids.js'
import { ErrorCode } from './error-codes.js'
import { starterPetSync } from './starter-pet-choice.js'
import { ensure } from './handlers/common.js'
import { petModelEligibility } from './pet-model-eligibility.js'
import { taskPetPresentation } from './task-pet-presentation.js'
import { preciseStationPetPresentation } from './home-station-lock.js'
import { presentHomeTalentIds } from './home-production-clock.js'
import { withDuelComprehension } from './pet-duel-comprehension.js'
import { captureTalentTier } from './capture-talent-progress.js'
import { presentLaborInfo } from './pet-labor.js'
import { presentGeneSlots } from './pet-gene-slots.js'
import { presentWireGenes } from './pet-wire-profile.js'
import { initialPetSatiety } from './pet-initial-satiety.js'
import { petProfileSkills } from './pet-world-skills.js'
import { presentPetFavor } from './pet-favor.js'
import { sharedRow } from './shared-rows.js'
import { homeConstant } from './home-buffs.js'

// Set difference of the complete historical259 and current258 pet catalogs.
// Historical sorted-ID SHA256:974c1e5087d3c0d1942d163c342ef1a55709367c96b66f0307eed96830d92e41.
// Identity evidence only: never read an old table or translate a saved pet ID.
const retired = new Set([
    500189, 500190, 500191, 500192, 500193, 500194, 500195, 500196, 500197, 500198, 500199, 500200, 500227, 500229,
    500230, 500835,
])
const catalogs = new WeakMap()
function currentCatalog(tables) {
    const catalog = catalogs.get(tables)
    if (catalog) return catalog
    const rows = tables.get('pet')
    const ids = catalogIds(rows)
    ensure(ids, 'Current pet identity catalog is malformed', ErrorCode.GameConfig)
    // Reuse the shared pet/unit structural validation; an unrelated missing
    // model is not grounds to reject another valid owned/sent pet.
    petModelEligibility(tables, rows[0].id)
    catalogs.set(tables, ids)
    return ids
}
// A previously retired configuration becomes usable again if a later
// current table actually contains it. Never hide arbitrary missing rows.
export function isRetiredPetConfig(tables, id) {
    return retired.has(id) && !currentCatalog(tables).has(id)
}
function guid(value) {
    const text = String(value)
    ensure(
        /^\d+$/.test(text) &&
            BigInt(text) > 0n &&
            BigInt(text) <= 0xffffffffffffffffn &&
            (typeof value !== 'number' || Number.isSafeInteger(value)),
        'Invalid unavailable pet presentation identity',
        ErrorCode.GameConfig,
    )
    return BigInt(text).toString()
}

// Wire projection only. Lua6517 syncPetItem calls errorf (Lua error) on the
// first missing pet config, while the native Store still caches that object.
// Retain all saved assets/jobs/history; omit only proven retired identities.
// Never manufacture tombstones: Lua removePet requires a previously created
// box index, which these missing definitions could never safely initialize.
export function petModelPresentation(tables, state, payload, profilesOnly = false) {
    if (payload == null) return payload
    ensure(
        typeof payload === 'object' && !Array.isArray(payload),
        'Invalid pet presentation payload',
        ErrorCode.GameConfig,
    )
    const catalog = currentCatalog(tables),
        hidden = new Set()
    ensure(Array.isArray(petView(state)), 'Invalid owned pet collection', ErrorCode.GameConfig)
    const inspect = (pet) => {
        ensure(
            Number.isSafeInteger(pet?.config_id) && pet.config_id > 0,
            'Invalid pet configuration identity',
            ErrorCode.GameConfig,
        )
        if (catalog.has(pet.config_id)) {
            ensure(
                petModelEligibility(tables, pet.config_id).eligible,
                `Referenced pet model is unavailable (${pet.config_id})`,
                ErrorCode.GameConfig,
            )
            return true
        }
        ensure(retired.has(pet.config_id), 'Unknown missing pet configuration', ErrorCode.PetConfNotExist)
        hidden.add(guid(pet.guid))
        return false
    }
    const bag = payload.pet_infos
    // A profile-only patch has no GUID-only operations to resolve against
    // retired pets. Its actual profiles still pass through inspect below.
    if (!profilesOnly || bag?.guid || bag?.add_guid) for (const pet of petView(state)) inspect(pet)
    ensure(
        bag === undefined || (bag && typeof bag === 'object' && !Array.isArray(bag)),
        'Invalid pet presentation payload',
        ErrorCode.GameConfig,
    )
    ensure(bag?.pets === undefined || Array.isArray(bag.pets), 'Invalid pet presentation rows', ErrorCode.GameConfig)
    const pets = bag?.pets?.filter(inspect)
    if (!hidden.size) return payload
    // A changed catalogue does not invalidate already-known retired IDs.
    // Current rows always win; saved assets remain untouched by projection.
    for (const key of ['add_guid', 'guid'])
        ensure(
            bag?.[key] === undefined || Array.isArray(bag[key]),
            'Invalid pet presentation identity list',
            ErrorCode.GameConfig,
        )
    if (!bag) return payload
    return {
        ...payload,
        pet_infos: {
            ...bag,
            ...(pets ? { pets } : {}),
            ...(bag?.add_guid ? { add_guid: bag.add_guid.filter((id) => !hidden.has(guid(id))) } : {}),
            ...(bag.guid ? { guid: bag.guid.filter((id) => !hidden.has(guid(id))) } : {}),
        },
    }
}

export function petSyncPresentation(tables, state, payload, protocol, { profilesOnly = false } = {}) {
    const result = preciseStationPetPresentation(
        tables,
        state,
        starterPetSync(
            tables,
            state,
            taskPetPresentation(tables, state, petModelPresentation(tables, state, payload, profilesOnly)),
        ),
    )
    const bag = result?.pet_infos
    if (!bag?.pets) return result
    // Wire projections depend only on the pet and current tables.
    // Keep the original sealed row as the cache key.
    const pets = bag.pets.map((pet) => {
        const present = () => presentProfile(tables, pet)
        return sharedRow(protocol, 'CSProtoPetInfoSync', pet, tables, present) ?? present()
    })
    return { ...result, pet_infos: { ...bag, pets } }
}

function presentProfile(tables, pet) {
    const talents = presentHomeTalentIds(tables, pet.talent_id)
    const profile = talents === pet.talent_id ? pet : { ...pet, talent_id: talents }
    const row = withDuelComprehension(tables, presentPetFavor(petProfileSkills(tables, profile)))
    // 1 is the server's permanent roster marker. PetbaseInfo uses
    // PT_NORMAL=0, independently of the combat GUID's actor type.
    // Full profiles have a fresh duel projection. Partial updates
    // must not manufacture a tier or overwrite an existing one.
    if (!Array.isArray(pet.comprehension)) return row.type === 1 ? { ...row, type: 0 } : row
    if (row.type === 1) {
        row.type = 0
        // Local rank 1 is the initial ancestry budget. Current owned
        // profiles carry 0 before evolution. Keep higher values intact.
        if (row.rank === 1) row.rank = 0
    }
    if ((!row.soul_link_level || row.soul_link_level === '0') && tables.find('pet', row.config_id)?.starsoulId)
        row.soul_link_level = ((1n << 32n) | 1n).toString()
    row.talent_grade = captureTalentTier(tables, pet)
    if (Array.isArray(pet.gene_infos)) {
        row.gene_state = presentGeneSlots(tables, pet)
        row.gene_infos = presentWireGenes(tables, pet)
    }
    // 6517 flags hunger below the fatigue line. The zero-food work
    // achievement still uses the exact balance, independent of this flag.
    if (pet.satiety_val !== undefined)
        row.work_hungry = pet.satiety_val < homeConstant(tables, 'PET_HOME_TIRED_SATIETY')
    if (pet.canteen_id && pet.auto_state === 1) row.auto_state = 2
    if (pet.labor_infos) row.labor_infos = presentLaborInfo(pet.labor_infos)
    return row
}

// 5988 uses a normal PetbaseInfo. Keep server ownership, internal gene-pair
// counts and the temporary hunger exemption out of the client profile.
export function trialPetPresentation(tables, pet) {
    if (pet?.type !== 2 || !pet.customized_id || !Array.isArray(pet.comprehension)) return petProfileSkills(tables, pet)
    const custom = tables.find('pet_customized', pet.customized_id)
    if (!custom || custom.petId !== pet.config_id) return petProfileSkills(tables, pet)
    const profile = { ...pet, type: 0, rank: 0, base_lv: custom.level, catch_item: custom.starlinkCard }
    if (pet.satiety_val === initialPetSatiety(tables, pet.config_id, { temporary: true }))
        profile.satiety_val = initialPetSatiety(tables, pet.config_id)
    return presentProfile(tables, profile)
}
