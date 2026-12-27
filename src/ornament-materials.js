import { heroView } from './roster-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'

import { ornamentLevels } from './ornament-values.js'

export function ornamentLevelReturn(tables, item, missingCode) {
    const level = item.lv === undefined ? 0 : item.lv
    ensure(Number.isSafeInteger(level) && level >= 0, 'Invalid saved ornament level', ErrorCode.GameConfig)
    const matches = ornamentLevels(tables, item.id)?.get(level)
    ensure(matches?.length, 'Ornament level return unavailable', missingCode)
    ensure(
        matches.every((row) => row.return_item === matches[0].return_item),
        'Conflicting ornament level return',
        ErrorCode.GameConfig,
    )
    ensure(typeof matches[0].return_item === 'string', 'Invalid ornament level return', ErrorCode.GameConfig)
    return parseRewards(matches[0].return_item)
}

// Removal uses a GUID filter. Resolve exactly one row for each selected
// identity before spending or clearing anything, including in older saves.
export function selectedOrnaments(state, selected) {
    const owned = new Map()
    for (const item of state.ornaments ?? []) {
        if (!selected.has(item.guid)) continue
        ensure(!owned.has(item.guid), 'Ambiguous ornament identity', ErrorCode.GameConfig)
        owned.set(item.guid, item)
    }
    return owned
}

export function wornOrnamentGuids(state) {
    const worn = new Set()
    for (const hero of heroView(state)) for (const guid of hero.oguid ?? []) if (guid) worn.add(guid)
    return worn
}

export function ornamentMaterial(owned, worn, guid) {
    const item = owned.get(guid)
    ensure(item && !item.trial && !item.trail, 'Ornament material not owned', ErrorCode.OrnamentNotExist)
    ensure(!item.lock, 'Ornament material is locked', ErrorCode.LockOrnament)
    ensure(
        (!item.wear_hero || item.wear_hero === '0') && !worn.has(guid),
        'Ornament material is equipped',
        ErrorCode.EquipOrnament,
    )
    return item
}
