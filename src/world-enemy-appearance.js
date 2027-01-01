import { massKiboRow } from './mass-kibo-source.js'
import { worldView } from './world-object-draft.js'
import { captureAppearanceSnapshot } from './capture-appearance-snapshot.js'

// Current EnemyCustomizationUtility/EnemyGroupSync derive fixed appearance
// before reading a fixed group's server fields. This is not a spawn RNG.
const caches = new WeakMap()
const numbers = (value) =>
    String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
function fixedPair(value) {
    const rows = String(value ?? '')
        .split('|')
        .filter(Boolean)
        .map((part) => part.split('#').map(Number))
    return rows.length === 1 && rows[0].length === 2 && rows[0][0] > 0 && rows[0][1] === 100 ? rows[0][0] : 0
}
function model(tables) {
    if (!caches.has(tables)) caches.set(tables, { groups: new Map(), variants: new Map() })
    return caches.get(tables)
}
function variant(tables, id, cache) {
    if (cache.has(id)) return cache.get(id)
    const config = tables.find('pet_customized', id)
    let result = null
    if (config) {
        const pet = tables.find('pet', config.petId),
            chosen = fixedPair(config.colorParam),
            color = numbers(pet?.petSpecial).includes(chosen) ? chosen : 0,
            colorful = fixedPair(config.starColorParam),
            flash = numbers(config.dna).some((gene) => tables.find('pet_dna', gene)?.rarity === 6),
            special = color ? (flash ? 3 : 1) : colorful ? (flash ? 5 : 4) : flash ? 2 : 0
        if (special) result = Object.freeze({ special, color, colorful })
    }
    cache.set(id, result)
    return result
}
export function enemyBasePetId(tables, enemy) {
    return enemy?.petCategory === 30 && enemy.petId > 0
        ? tables.find('pet_customized', enemy.petId)?.petId
        : enemy?.petId
}
export function configuredEnemyGroupAppearance(tables, groupId) {
    const cache = model(tables)
    if (cache.groups.has(groupId)) return cache.groups.get(groupId)
    const group = tables.find('world_enemy_group', groupId),
        packs = numbers(group?.enemyList)
    let result = null
    for (let index = 0; index < packs.length; index++) {
        const pack = tables.find('enemy_pack', packs[index]),
            enemy = tables.find('enemy', pack?.enemyId),
            appearance = enemy?.petId > 0 && variant(tables, enemy.petId, cache.variants)
        if (appearance) {
            result = Object.freeze({
                ...appearance,
                index,
                packId: pack.id,
                enemyId: enemy.id,
                displayCount: group.displayCount,
            })
            break
        }
    }
    cache.groups.set(groupId, result)
    return result
}

// Read only a published natural slot. Fixed customized pets have their own
// initializer. A group may represent several ordinary members and one variant.
export function wildSlotAppearance(tables, state, actor, petId) {
    const map = state.world.map_id
    const record = worldView(state)?.[map + ':' + actor.object_id]
    const expand = record?.expand_data,
        spawned = massKiboRow(record, map)
    if (
        !expand ||
        (expand.dynamic_obj && !spawned) ||
        (!expand.battle_group?.special_type && !expand.random_battle_group?.special_type)
    )
        return
    const row = spawned ?? tables.find('worldmap_' + map, actor.object_id)
    if (row?.cityId !== map) return
    const type = tables.find('world_spawner', row.spawnerId)?.objectType
    const group = type === 50 ? expand.battle_group : type === 51 ? expand.random_battle_group : null
    if (!group?.special_type || (group.special_index ?? 0) !== actor.slot) return
    if (type === 50 && configuredEnemyGroupAppearance(tables, row.expandId)) return
    const groupId = type === 50 ? row.expandId : group.record_group_id
    const roster = tables.find('world_enemy_group', groupId)?.enemyList
    if (Number(roster?.split('|')[actor.slot]) !== actor.pack_id) return
    const special = group.special_type,
        color = group.color ?? 0,
        colorful = group.colorful ?? 0
    petId ??= enemyBasePetId(tables, tables.find('enemy', actor.config_id))
    if (!petId) return
    if (!captureAppearanceSnapshot({ config_id: petId, special, color, colorful })) return
    const pet = tables.find('pet', petId)
    if (color && !numbers(pet?.petSpecial).includes(color)) return
    if (
        colorful &&
        (!pet?.petColorParam?.split('|').some((pair) => Number(pair.split('#')[0]) === colorful) ||
            !tables.get('pet_color').some((entry) => entry.starcolorId === colorful))
    )
        return
    return { special, color, colorful }
}
