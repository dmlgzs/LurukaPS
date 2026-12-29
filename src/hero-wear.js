import { ErrorCode } from './error-codes.js'
import { HERO_ACCESSORY_SLOT_COUNT as slots } from './hero-accessory-slots.js'
import { ensure } from './handlers/common.js'
import { recordSoulWear } from './open-page-progress.js'
import { editHeroes } from './roster-draft.js'
import { selectedOrnaments } from './ornament-materials.js'

// A zero GUID explicitly removes the soul in 6046. An omitted soul in
// QuickWear is not a request to remove it, so that path skips this function.
export function moveHeroSoul(c, hero, guid, owners) {
    const souls = c.state.player.soulessence_infos.soulessences
    const soul = guid ? souls.find((row) => row.guid === guid) : null
    ensure(!guid || soul, 'Soul essence not owned', ErrorCode.SoulEssenceNotExist)
    if (soul) {
        ensure(
            c.tables.find('soulessence', soul.id),
            'Soul essence configuration unavailable',
            ErrorCode.SoulEssenceConfNotExist,
        )
        ensure(c.tables.find('hero', hero.conf_id), 'Hero configuration unavailable', ErrorCode.HeroNotExist)
        // The quick list sorts by profession. It does not prohibit transfers.
        editHeroes(
            c.state,
            (other) => other.guid !== hero.guid && other.wguid === guid,
            (other) => {
                owners.add(other.guid)
                other.wguid = 0
            },
        )
    }
    for (const old of souls) if (old.wear_hero === hero.guid && old !== soul) old.wear_hero = '0'
    hero.wguid = soul?.guid ?? 0
    if (soul) {
        soul.wear_hero = hero.guid
        recordSoulWear(c, hero.guid)
    }
}

// The client submits only changed GUIDs. Derive positions from accessory.type
// and retain every unselected position. Collect displaced items for 6029.
export function moveHeroOrnaments(c, hero, guids, owners) {
    const selected = new Set(guids)
    ensure(guids.length <= slots && selected.size === guids.length, 'Invalid quick equipment selection')
    if (!selected.size) return []
    const current = hero.oguid ?? []
    const wanted = new Set([...selected, ...current.slice(0, slots).filter(Boolean)])
    const items = selectedOrnaments(c.state, wanted)
    const bySlot = new Map()
    for (const guid of guids) {
        const item = items.get(guid)
        ensure(item, 'Ornament not owned', ErrorCode.OrnamentNotExist)
        const config = c.tables.find('accessory', item.id)
        ensure(config, 'Ornament configuration unavailable', ErrorCode.OrnamentConfFail)
        ensure(
            Number.isInteger(config.type) && config.type >= 1 && config.type <= slots,
            'Invalid ornament slot configuration',
            ErrorCode.GameConfig,
        )
        const slot = config.type - 1
        ensure(!bySlot.has(slot), 'Duplicate ornament slots')
        bySlot.set(slot, item)
    }
    const changed = []
    for (const [slot, item] of bySlot) {
        const old = items.get(current[slot])
        if (old && !selected.has(old.guid) && old.wear_hero === hero.guid) {
            old.wear_hero = '0'
            changed.push(old)
        }
        item.wear_hero = hero.guid
        changed.push(item)
    }
    editHeroes(
        c.state,
        (other) => other.guid !== hero.guid && other.oguid?.some((id) => selected.has(id)),
        (other) => {
            owners.add(other.guid)
            other.oguid = other.oguid.map((id) => (selected.has(id) ? 0 : id))
        },
    )
    hero.oguid = current.map((id) => (selected.has(id) ? 0 : id))
    while (hero.oguid.length < slots) hero.oguid.push(0)
    for (const [slot, item] of bySlot) hero.oguid[slot] = item.guid
    return changed
}

export function removeHeroOrnaments(c, hero, request) {
    ensure(
        request.remove_all || (Number.isInteger(request.type) && request.type >= 1 && request.type <= slots),
        'Invalid ornament removal slot',
    )
    const current = [...(hero.oguid ?? [])]
    while (current.length < slots) current.push(0)
    const selected = request.remove_all
        ? current.slice(0, slots).filter(Boolean)
        : [current[request.type - 1]].filter(Boolean)
    if (!selected.length) return []
    const wanted = new Set(selected)
    ensure(wanted.size === selected.length, 'Duplicate equipped ornament binding', ErrorCode.GameConfig)
    const items = selectedOrnaments(c.state, wanted)
    const removed = []
    for (let slot = 0; slot < slots; slot++) {
        if (!current[slot] || (!request.remove_all && slot !== request.type - 1)) continue
        const item = items.get(current[slot])
        ensure(item, 'Equipped ornament missing', ErrorCode.OrnamentNotExist)
        ensure(item.wear_hero === hero.guid, 'Equipped ornament owner mismatch', ErrorCode.GameConfig)
        current[slot] = 0
        removed.push(item)
    }
    hero.oguid = current
    for (const item of removed) item.wear_hero = '0'
    return removed
}
