import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Current AccessoryManager.AddRedot06029721 registers slots1..5 and
// CheckAccessorySlotReddot06029723 directly indexes HeroData's list atslot-1.
export const HERO_ACCESSORY_SLOT_COUNT = 5
const checked = new WeakSet()

// Both HeroItemInfo.wguid and oguid reference uint32 equipment instances.
// A decimal string may encode correctly but miss numeric inventory lookups.
function equipmentGuid(guid) {
    const id = typeof guid === 'string' && /^\d+$/.test(guid) ? Number(guid) : guid
    ensure(
        Number.isInteger(id) && id >= 0 && id <= 0xffffffff,
        'Saved equipment slot binding is not a uint32 identifier',
        ErrorCode.GameConfig,
    )
    return id
}
export function repairHeroAccessorySlots(tables, state) {
    if (!checked.has(tables)) {
        const types = [...new Set(tables.get('accessory').map((row) => row.type))].sort((a, b) => a - b)
        ensure(
            types.length === HERO_ACCESSORY_SLOT_COUNT && types.every((type, index) => type === index + 1),
            'Current accessory slot directory does not match the client',
            ErrorCode.GameConfig,
        )
        checked.add(tables)
    }
    const heroes = state.player.heros_info.heros,
        planned = []
    for (const hero of heroes) {
        ensure(
            hero.oguid === undefined || Array.isArray(hero.oguid),
            'Saved hero accessory slot list is malformed',
            ErrorCode.GameConfig,
        )
        const wguid = hero.wguid === undefined ? undefined : equipmentGuid(hero.wguid)
        const prior = hero.oguid ?? []
        let slots
        for (let i = 0; i < prior.length; i++) {
            const guid = prior[i]
            const id = equipmentGuid(guid)
            if (id !== guid) {
                slots ??= prior.slice()
                slots[i] = id
            }
        }
        if (prior.length < HERO_ACCESSORY_SLOT_COUNT) {
            slots ??= prior.slice()
            while (slots.length < HERO_ACCESSORY_SLOT_COUNT) slots.push(0)
        }
        if (slots || wguid !== hero.wguid) planned.push({ hero, slots, wguid })
    }
    // Validate the whole plan before changing any hero. Keep extended slots.
    for (const { hero, slots, wguid } of planned) {
        if (slots) hero.oguid = slots
        if (wguid !== hero.wguid) hero.wguid = wguid
    }
    return planned.length > 0
}
