import { heroView } from './roster-draft.js'
import { starterProfileMode } from './starter-profile.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// Explicit sandbox/legacy policy: make configured usable cosmetics available.
// Ownership and equipped appearance are separate CBT3 data channels.
const catalogs = new WeakMap()
export function appearanceCatalog(tables) {
    if (!catalogs.has(tables)) {
        const clothes = tables
            .get('clothing_item')
            .filter(
                (row) =>
                    row.id > 0 &&
                    (row.clothingAvatarM ||
                        row.clothingAvatarF ||
                        row.weaponAvatarM ||
                        row.weaponAvatarF ||
                        row.resPathM ||
                        row.resPathF),
            )
        const skins = tables.get('hero_clothing').filter((row) => row.clothingid > 0 && row.hero > 0 && row.unitId > 0)
        const defaults = String(tables.get('game').find((row) => row.title === 'CLOTHING_DEFAULT_CONF')?.value ?? '')
            .split('|')
            .map((token) => {
                const [type, id] = token.split('#').map(Number)
                if (
                    !Number.isInteger(type) ||
                    !Number.isInteger(id) ||
                    !clothes.some((row) => row.id === id && row.typeId === type)
                )
                    throw Error('Invalid CLOTHING_DEFAULT_CONF')
                return { type, id }
            })
        catalogs.set(tables, {
            clothes: new Map(clothes.map((row) => [row.id, row])),
            skins: new Map(skins.map((row) => [row.clothingid, row])),
            defaults,
        })
    }
    return catalogs.get(tables)
}
export function ensureAppearance(tables, state) {
    const catalog = appearanceCatalog(tables)
    if (starterProfileMode(state) === 'normal') {
        // Current table names the two necessary default equip parts. Preserve
        // genuinely acquired lists; do not blanket-own the skin catalogue.
        state.unlockedClothes = [
            ...new Set([...(state.unlockedClothes ?? []), ...catalog.defaults.map((row) => row.id)]),
        ]
        state.unlockedHeroSkins ??= {}
        // Current HeroStore.HasHeroClothing/InitHeroClothing treat a row with
        // clothingid == hero as the universally available base appearance.
        // Mirror that only for actually owned heroes; never add other skins.
        for (const hero of heroView(state)) {
            const base = catalog.skins.get(hero.conf_id)
            if (base?.hero !== hero.conf_id) continue
            const owned = (state.unlockedHeroSkins[hero.conf_id] ??= [])
            if (!owned.includes(base.clothingid)) owned.push(base.clothingid)
        }
        state.player.basic_info.clothes_info = normalizeClothes(tables, state.player.basic_info.clothes_info)
        return
    }
    state.unlockedClothes = [...new Set([...(state.unlockedClothes ?? []), ...catalog.clothes.keys()])]
    state.unlockedHeroSkins ??= {}
    const owned = new Set(
        heroView(state)
            .filter((hero) => !hero.type || hero.type === 1)
            .map((hero) => hero.conf_id),
    )
    for (const row of catalog.skins.values()) {
        if (!owned.has(row.hero)) continue
        const list = (state.unlockedHeroSkins[row.hero] ??= [])
        if (!list.includes(row.clothingid)) list.push(row.clothingid)
    }
    state.player.basic_info.clothes_info = normalizeClothes(tables, state.player.basic_info.clothes_info)
}
export function normalizeClothes(tables, info = {}) {
    const parts = [...(info?.parts ?? [])]
    // Native PageCustomClothes.SaveData uses Enumerable.First<int> for each
    // single-select slot. Empty costume/weapon data must not reach that path.
    // Restore required slots from game.CLOTHING_DEFAULT_CONF, preserving edits.
    for (const fallback of appearanceCatalog(tables).defaults) {
        const index = parts.findIndex((part) => part.type === fallback.type)
        if (index < 0) parts.push({ ...fallback })
        else if (!parts[index].id) parts[index] = { ...parts[index], id: fallback.id }
    }
    return { ...info, parts }
}
export function validateClothingStocking(tables, info, part) {
    // Current SaveData06015b4a writes type99 from GetSilkValue060299e2.
    // It references clothing_stocking, not an owned clothing_item slot.
    const costume = info.parts.find((entry) => entry.type === 1),
        clothing = appearanceCatalog(tables).clothes.get(costume?.id)
    ensure(clothing?.stocks === 1, 'Equipped costume does not support stockings', ErrorCode.ClothesTypeIdValid)
    const choices = String(clothing.stockingRecommendIds ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
    // EnsureStockingList06015b43 uses this exact current costume list for UI
    // selection. Do not grant stocking IDs as separate clothing ownership.
    ensure(
        choices.length > 0 &&
            choices.every((id) => Number.isInteger(id) && id > 0) &&
            new Set(choices).size === choices.length,
        'Costume stocking selection configuration is damaged',
        ErrorCode.GameConfig,
    )
    ensure(choices.includes(part.id), 'Stocking does not belong to the equipped costume', ErrorCode.ClothesTypeIdValid)
    ensure(tables.find('clothing_stocking', part.id), 'Configured stocking row is unavailable', ErrorCode.GameConfig)
    // stocks is a packed uint32, not a normalized0..1 alpha. Preserve its raw
    // value, including zero; no official server-side range was recovered.
    const value = part.stocks ?? 0
    ensure(
        Number.isInteger(value) && value >= 0 && value <= 0xffffffff,
        'Invalid stocking value',
        ErrorCode.InvalidArgument,
    )
}
export function clothesSnapshot(tables, state) {
    const catalog = appearanceCatalog(tables)
    return { unlock_clothes: (state.unlockedClothes ?? []).filter((id) => catalog.clothes.has(id)) }
}
export function heroSkinsSnapshot(tables, state) {
    const catalog = appearanceCatalog(tables)
    return {
        hero_skin_info: Object.entries(state.unlockedHeroSkins ?? {}).map(([hero, ids]) => ({
            // Native SyncHeroClothingOwned keys this by config ID, not hero GUID.
            hero_id: String(hero),
            skin_id: ids.filter((id) => catalog.skins.get(id)?.hero === Number(hero)),
        })),
    }
}

// 11901 replaces the complete list for each included hero. Only 11902
// marks a costume as new, even if the hero is not in the roster yet.
export function appearanceRewardPackets(game, state, previousClothes, previousSkins) {
    const packets = []
    // grantAppearanceReward only appends. An editable draft may wrap an
    // unchanged array in a different object on first access.
    if ((state.unlockedClothes?.length ?? 0) > (previousClothes?.length ?? 0))
        packets.push(game.packet('SCProtoClothesInfoSync', clothesSnapshot(game.tables, state)))
    if (state.unlockedHeroSkins === previousSkins) return packets
    const { hero_skin_info } = heroSkinsSnapshot(game.tables, state)
    const changed = [],
        unlocks = new Set()
    for (const row of hero_skin_info) {
        const owned = previousSkins?.[row.hero_id]
        let added = false
        for (const id of row.skin_id) {
            if (owned?.includes(id)) continue
            added = true
            if (id !== Number(row.hero_id)) unlocks.add(id)
        }
        if (added) changed.push(row)
    }
    if (changed.length) packets.push(game.packet('SCProtoHeroSkinMessageSync', { hero_skin_info: changed }))
    for (const skin_id of unlocks) packets.push(game.packet('SCProtoHeroSkinUnLockSync', { skin_id }))
    return packets
}
