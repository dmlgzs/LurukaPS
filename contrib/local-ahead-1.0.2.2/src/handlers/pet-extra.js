import { ErrorCode } from '../error-codes.js'
import { ensure, hero, pet } from './common.js'
import { optionalRows } from './table-optional.js'
import { u64 } from '../combat-state.js'

// Pet/hero requests 6008 StarUpHero / 6545 MovePetLen / 10802 PetTransformReq.
//
// Evidence (client 1.0.2.2):
//  · 6008 carries a hero guid (CSUint64.u64). Hero stars are stored on the hero
//    row, but no shipped table defines star-up costs or a star cap (talent_rank
//    is hero rank, not star), so the upgrade cannot be priced.
//  · 6545 carries an item id for a pet "lens". No lens table exists in the
//    export manifest; pet_catchitem has no id column and no lens entry.
//  · 10802 adds/removes a transform pet by pet guid and transform config id.
//    The client answers with 10803 PetTransformNtf (CSPetTransformRsq) and has
//    AddTransformPetFailed / TransformPetNotExists error codes, but no
//    pet_transform configuration table is shipped. Removal from a saved
//    transform list stays possible; adding requires the missing config.
function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}
// CSPetTransformRsq success marker; business failures use ErrorCode names.
const ERROR_CODE_NONE = 0

export function registerPetExtra(on) {
    on('StarUpHero', (c, r) => {
        const guid = u64(r.u64)
        ensure(guid !== '0', 'Invalid hero guid')
        const row = hero(c.state, guid)
        ensure(
            Number.isInteger(row.hero_star ?? 0) && (row.hero_star ?? 0) >= 0,
            'Invalid saved hero star',
            ErrorCode.GameConfig,
        )
        ensure(false, 'Hero star-up configuration unavailable', ErrorCode.HeroStarUpCheckFailed)
    })
    on('MovePetLen', (c, r) => {
        const item = uint(r.item_id ?? 0, 'pet lens item')
        ensure(item > 0, 'Invalid pet lens item')
        ensure(c.tables.find('common_item', item), 'Unknown pet lens item', ErrorCode.InvalidArgument)
        ensure(false, 'Pet lens configuration unavailable', ErrorCode.GameConfig)
    })
    on('PetTransformReq', (c, r) => {
        const guid = u64(r.pet_guid),
            config = uint(r.pet_transform_configId ?? 0, 'pet transform config')
        ensure(typeof (r.is_add ?? false) === 'boolean', 'Invalid pet transform flag')
        pet(c.state, guid)
        const list = c.state.petTransforms ?? []
        ensure(
            Array.isArray(list) && list.every((entry) => typeof entry === 'string'),
            'Malformed pet transform list',
            ErrorCode.GameConfig,
        )
        if (!r.is_add) {
            ensure(list.includes(guid), 'Transform pet does not exist', ErrorCode.TransformPetNotExists)
            c.state.petTransforms = list.filter((entry) => entry !== guid)
            // The 10802 response and the 10803 notification share CSPetTransformRsq.
            return { error_code: ERROR_CODE_NONE, del_transform_pets: [guid] }
        }
        ensure(config > 0, 'Invalid pet transform config')
        const row = optionalRows(c.tables, 'pet_transform').find((entry) => entry.id === config)
        ensure(row, 'Pet transform configuration unavailable', ErrorCode.TransformPetNotExists)
        ensure(!list.includes(guid), 'Pet is already transformed', ErrorCode.AddTransformPetFailed)
        c.state.petTransforms = [...list, guid]
        return { error_code: ERROR_CODE_NONE }
    })
}
