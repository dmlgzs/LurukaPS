import { markAchievementSource, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { HERO_ACCESSORY_SLOT_COUNT } from './hero-accessory-slots.js'
import { permanentHeroFavorRecords } from './hero-favor-ownership.js'
import { requestStateWrite, requestFact } from './request-writes.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    catalogs = new WeakMap(),
    warnings = new WeakMap()
function catalog(tables) {
    if (!catalogs.has(tables)) {
        const items = new Map(tables.get('accessory').map((row) => [row.id, row])),
            levels = new Set(),
            itemLevels = new Map(),
            rarities = new Set([...items.values()].map((row) => row.rarity))
        for (const row of tables.get('accessory_level')) {
            if (!uint(row.level) || !items.has(row.accessoryId)) continue
            levels.add(row.level)
            if (!itemLevels.has(row.accessoryId)) itemLevels.set(row.accessoryId, new Set())
            itemLevels.get(row.accessoryId).add(row.level)
        }
        const grades = new Map([...rarities].map((rarity) => [rarity, new Set([0])]))
        for (const row of tables.get('accessory_upgrade')) {
            if (!grades.has(row.rarity)) continue
            ensure(
                uint(row.grade) && row.grade > 0 && !grades.get(row.rarity).has(row.grade),
                'Invalid ornament star progress catalogue',
                ErrorCode.GameConfig,
            )
            grades.get(row.rarity).add(row.grade)
        }
        const maximumStar = Math.max(0, ...[...grades.values()].flatMap((values) => [...values]))
        catalogs.set(tables, { items, levels, itemLevels, rarities, grades, maximumStar })
    }
    return catalogs.get(tables)
}
export function ornamentProgressRule(tables, tokens) {
    const [kind, a, b, count] = tokens
    if (kind === 12212) return tokens.length === 3 && a === 0 && uint(b) && b > 0
    if (kind === 15034)
        return (
            tokens.length === 3 &&
            a === HERO_ACCESSORY_SLOT_COUNT &&
            uint(b) &&
            b > 0 &&
            tables.find('common_condition', kind)?.name === 'HeroEquipStarMax' &&
            catalog(tables).maximumStar > 0
        )
    if (
        ![12275, 13005, 13036, 15033, 16018].includes(kind) ||
        tokens.length !== 4 ||
        ![a, b, count].every(uint) ||
        !count
    )
        return false
    const model = catalog(tables)
    if (kind === 15033)
        return (
            tables.find('common_condition', kind)?.name === 'EquipRarityStar' &&
            b > 0 &&
            (a === 0 ? [...model.grades.values()].some((g) => g.has(b)) : model.grades.get(a)?.has(b) === true)
        )
    if (kind === 16018)
        return (
            tables.find('common_condition', kind)?.name === 'EquipStarWithHero' &&
            a > 0 &&
            a <= HERO_ACCESSORY_SLOT_COUNT &&
            b > 0 &&
            [...model.grades.values()].some((g) => g.has(b))
        )
    if (kind === 13005) return (a === 0 || model.rarities.has(a)) && model.levels.has(b)
    if (kind === 12275)
        return (
            tables.find('common_condition', kind)?.name === 'HeroEquipQuality' &&
            model.rarities.has(a) &&
            b > 0 &&
            b <= HERO_ACCESSORY_SLOT_COUNT
        )
    return model.levels.has(a) && b > 0 && b <= HERO_ACCESSORY_SLOT_COUNT
}
function enhancement(state) {
    const value = readDraftField(state, 'ornamentEnhanceProgress')
    if (value === undefined) return { version: 1, count: 0, revision: 0 }
    ensure(
        value && !Array.isArray(value) && value.version === 1 && uint(value.count) && uint(value.revision),
        'Invalid ornament enhancement progress',
        ErrorCode.GameConfig,
    )
    return value
}
export function recordOrnamentEnhancement(state, guid) {
    const old = enhancement(state)
    markAchievementSource(state, 'ornaments')
    state.ornamentEnhanceProgress = {
        version: 1,
        count: Math.min(0xffffffff, old.count + 1),
        revision: Math.min(0xffffffff, old.revision + 1),
    }
    requestStateWrite(state, 'ornamentEnhanceProgress')
    requestFact(state, 'ornament.enhanced', { guid })
}
function ownedFacts(tables, state, facts) {
    const key = 'current-permanent-ornament-progress'
    if (!facts.has(key)) {
        const model = catalog(tables),
            records = new Map(),
            items = readDraftField(state, 'ornaments') ?? [],
            seen = new Set()
        ensure(Array.isArray(items), 'Owned ornament progress source is malformed', ErrorCode.GameConfig)
        for (const item of items) {
            ensure(
                item && typeof item === 'object',
                'Owned ornament progress record is malformed',
                ErrorCode.GameConfig,
            )
            if (item.trial || item.trail) continue
            const level = item.lv === undefined ? 0 : item.lv
            ensure(
                uint(item.guid) && item.guid > 0 && uint(item.id) && item.id > 0 && uint(level),
                'Malformed owned ornament progress source',
                ErrorCode.GameConfig,
            )
            ensure(!seen.has(item.guid), 'Duplicate ornament progress identity', ErrorCode.GameConfig)
            seen.add(item.guid)
            const config = model.items.get(item.id)
            // Preserve retired inventory, but do not guess its current rarity,
            // slot or supported level from a missing definition.
            if (!config || !model.itemLevels.get(item.id)?.has(level)) continue
            const grade = item.grade === undefined ? 0 : item.grade,
                validGrade = uint(grade) && model.grades.get(config.rarity)?.has(grade)
            if (!validGrade) {
                if (!warnings.has(tables)) warnings.set(tables, new Set())
                const key = `${item.guid}:${grade}`
                if (!warnings.get(tables).has(key)) {
                    warnings.get(tables).add(key)
                    if (warnings.get(tables).size > 256)
                        warnings.get(tables).delete(warnings.get(tables).values().next().value)
                    console.warn(
                        '[ornament-progress] ' +
                            JSON.stringify({
                                event: 'unverified-star',
                                guid: item.guid,
                                action: 'preserve-item-exclude-star-contribution',
                            }),
                    )
                }
            }
            records.set(item.guid, { item, config, level, grade: validGrade ? grade : null })
        }
        facts.set(key, records)
    }
    return facts.get(key)
}
export function ornamentProgressValue(tables, state, tokens, facts = new Map()) {
    if (!ornamentProgressRule(tables, tokens)) return null
    const [kind, a, b] = tokens
    if (kind === 12212) return enhancement(state).count
    const records = ownedFacts(tables, state, facts)
    if (kind === 13005)
        return [...records.values()].filter((row) => (!a || row.config.rarity === a) && row.level >= b).length
    if (kind === 15033)
        return [...records.values()].filter(
            (row) => (!a || row.config.rarity === a) && row.grade !== null && row.grade >= b,
        ).length
    const counted = new Set(),
        maximumStar = kind === 15034 ? catalog(tables).maximumStar : null,
        needed = kind === 16018 || kind === 15034 ? a : b
    for (const { actor: hero } of permanentHeroFavorRecords(tables, state)) {
        const worn = new Set()
        ensure(
            hero.oguid === undefined || Array.isArray(hero.oguid),
            'Equipped ornament progress slots malformed',
            ErrorCode.GameConfig,
        )
        for (const [slot, guid] of (hero.oguid ?? []).slice(0, HERO_ACCESSORY_SLOT_COUNT).entries()) {
            const row = records.get(guid)
            if (
                row &&
                row.config.type === slot + 1 &&
                row.item.wear_hero === hero.guid &&
                (kind === 15034
                    ? row.grade !== null && row.grade === maximumStar
                    : kind === 12275
                      ? row.config.rarity >= a
                      : kind === 16018
                        ? row.grade !== null && row.grade >= b
                        : row.level >= a)
            )
                worn.add(guid)
        }
        if (worn.size >= needed) counted.add(String(hero.guid))
    }
    return counted.size
}
