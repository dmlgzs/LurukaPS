import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// Current AccessoryManager.AddRedot06029721 registers slots1..5 and
// CheckAccessorySlotReddot06029723 directly indexes HeroData's list atslot-1.
export const HERO_ACCESSORY_SLOT_COUNT = 5
const checked = new WeakSet()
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
        const prior = hero.oguid ?? []
        let slots
        for (let i = 0; i < prior.length; i++) {
            const guid = prior[i]
            // HeroItemInfo.oguid and inventory keys are uint32. A string can
            // encode correctly on the wire but miss the server's numeric Map.
            const id = typeof guid === 'string' && /^\d+$/.test(guid) ? Number(guid) : guid
            ensure(
                Number.isInteger(id) && id >= 0 && id <= 0xffffffff,
                'Saved accessory slot binding is not a uint32 identifier',
                ErrorCode.GameConfig,
            )
            if (id !== guid) {
                slots ??= prior.slice()
                slots[i] = id
            }
        }
        if (prior.length < HERO_ACCESSORY_SLOT_COUNT) {
            slots ??= prior.slice()
            while (slots.length < HERO_ACCESSORY_SLOT_COUNT) slots.push(0)
        }
        if (slots) planned.push([hero, slots])
    }
    // Validate the whole plan before changing any hero. Keep extended slots.
    for (const [hero, slots] of planned) hero.oguid = slots
    return planned.length > 0
}
