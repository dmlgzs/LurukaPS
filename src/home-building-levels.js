import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

export function homeBuildingLevel(tables, build, config = tables.find('home_building', build.build_id)) {
    ensure(config, 'Home building level configuration is missing', ErrorCode.BuildConfNotFound)
    ensure(uint(config.level) && config.level > 0, 'Invalid base home building level', ErrorCode.GameConfig)
    const saved = build.build_level ?? 0
    ensure(uint(saved), 'Invalid saved home building level', ErrorCode.GameConfig)
    // Current totem UI treats old/missing0 as its initial level. Do not rewrite
    // the old instance merely to publish its current bag/scene presentation.
    return saved || config.level
}

export function homeBuildingBagLevels(tables, home, row, matchingInstances) {
    ensure(
        uint(row.total_num) && uint(row.used_num) && row.used_num <= row.total_num,
        'Invalid home building stock quantities',
        ErrorCode.GameConfig,
    )
    const stored = home.storedBuilds ?? []
    ensure(Array.isArray(stored), 'Invalid stored home building list', ErrorCode.GameConfig)
    const instances = matchingInstances ?? stored.filter((build) => build.build_id === row.build_id),
        remaining = row.total_num - row.used_num - instances.length
    ensure(remaining >= 0, 'Stored home buildings exceed available stock', ErrorCode.GameConfig)
    const levels = new Map(),
        add = (level, count) => levels.set(level, (levels.get(level) ?? 0) + count)
    for (const build of instances) add(homeBuildingLevel(tables, build), 1)
    if (remaining) add(homeBuildingLevel(tables, { build_id: row.build_id }), remaining)
    return [...levels].sort(([a], [b]) => a - b).map(([level, count]) => ({ level, count }))
}

export function selectHomeBuildingLevel(tables, home, row, requested) {
    const levels = homeBuildingBagLevels(tables, home, row),
        level = requested || levels.at(-1)?.level
    ensure(
        levels.some((entry) => entry.level === level && entry.count > 0),
        'Requested home building level is not available in the bag',
        ErrorCode.HomeBuildCannotLocate,
    )
    const build = (home.storedBuilds ?? []).find(
        (entry) => entry.build_id === row.build_id && homeBuildingLevel(tables, entry) === level,
    )
    return { build, level }
}
