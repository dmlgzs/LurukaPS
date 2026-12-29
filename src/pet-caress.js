import {
    CARESS_CATEGORY,
    petFavorConstant,
    petFavorPlan,
    applyPetFavorPlan,
    refreshPetFavorPeriod,
} from './pet-favor.js'

import { petByGuid, editPet } from './roster-draft.js'
import { isTemporaryPet } from './pet-guid.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

export const refreshPetCaressPeriod = refreshPetFavorPeriod

// 6555 only records an interaction. Only the separate 6534 request
// needs a mutable pet for favor and name changes.
export function caressTarget(tables, state, guid, { edit = false } = {}) {
    const homeId = petFavorConstant(tables, 'HOME_ID')
    ensure(homeId > 0, 'Missing home map configuration', ErrorCode.GameConfig)
    ensure(state.world.map_id === homeId, 'Pet caress requires the home scene', ErrorCode.PlayerNotInHome)
    const target = edit ? editPet(state, String(guid)) : petByGuid(state, String(guid))
    ensure(target && !isTemporaryPet(target), 'Pet not owned', ErrorCode.PetNotExist)
    return target
}

export function caressPet(tables, state, pet, now) {
    const once = petFavorConstant(tables, 'FONDLE_PET_FAVORABILITY_ONCE')
    const limit = petFavorConstant(tables, 'PET_FAVORABILITY_FONDLE_MAX')
    const plan = petFavorPlan(tables, state, pet, once, CARESS_CATEGORY, now, limit)
    if (plan.changed) applyPetFavorPlan(state, pet, plan)
    return {
        changed: plan.changed,
        response: { pet_guid: pet.guid, favor_exp_add: plan.gained, favor_lv_add: plan.levels },
    }
}
