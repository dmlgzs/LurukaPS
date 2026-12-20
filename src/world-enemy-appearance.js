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
