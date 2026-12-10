import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const catalogs = new WeakMap()

export function arenaFirstCardInfo(tables, state, id, sourceGuid, owned = false) {
    let catalog = catalogs.get(tables)
    if (!catalog) {
        const types = tables.get('pet_catchitem').filter((r) => r.type > 0 && r.cardBgImg)
        types.sort((a, b) => a.rarityOrder - b.rarityOrder || a.type - b.type)
        ensure(types.length, 'Arena card-back configuration unavailable', ErrorCode.GameConfig)
        catalog = {
            fallback: types[0].type,
            types: new Set(types.map((r) => r.type)),
            items: new Map(
                tables
                    .get('common_item')
                    .filter((r) => r.type === 410)
                    .map((r) => [r.id, r.subId]),
            ),
            warned: new Set(),
        }
        catalogs.set(tables, catalog)
    }
    const item = owned ? state.pets.find((p) => p.guid === sourceGuid)?.catch_item : undefined,
        type = catalog.items.get(item)
    if (item && !catalog.types.has(type) && !catalog.warned.has(item)) {
        catalog.warned.add(item)
        console.warn(`[npc-arena] Unknown saved catch card ${item}; using basic presentation without rewriting origin`)
    }
    // Wire11802 expects pet_catchitem.type, while permanent catches save the
    // common_item ID. Trials/NPCs/old missing origins use the least-rarity
    // current card for presentation only (official tutorial: type1).
    return { id, pet_guid: sourceGuid, catch_item: catalog.types.has(type) ? type : catalog.fallback }
}
