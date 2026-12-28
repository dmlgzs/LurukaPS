import { collectingSpawners } from './world-collecting-catalogue.js'
// Supported collecting objects leave chest, point, pet and repair facts unchanged.
// Everything outside that model keeps the conservative source notification.
export function worldAchievementSources(tables, key, before, after, fallback) {
    const match = typeof key === 'string' && /^([1-9]\d*):([1-9]\d*)$/.exec(key)
    if (
        !match ||
        [before, after].some(
            (row) =>
                row?.expand_data?.dynamic_obj ||
                row?.expand_data?.battle_group ||
                row?.expand_data?.random_battle_group ||
                row?.claims?.repair,
        )
    )
        return fallback
    try {
        const row = tables.find('worldmap_' + match[1], Number(match[2]))
        const spawner = row && tables.find('world_spawner', row.spawnerId)
        if (row?.cityId !== Number(match[1]) || spawner?.objectType !== 12) return fallback
        return collectingSpawners(tables).has(spawner.id) ? [] : fallback
    } catch {
        // Classification is optional. Missing or unrecognized source data
        // must never suppress the existing full observer or its validation.
        return fallback
    }
}
