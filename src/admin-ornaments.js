import { ornamentEntryEffects } from './ornament-entry-effects.js'

const configured = (text) =>
    String(text || '')
        .split('|')
        .filter(Boolean)
        .map((part) => Number(part.split('#')[0]))
const quality = (tables, id) => tables.find('accessory_quality', id)?.name ?? (id ? `品质 ${id}` : '无品质')

export function ornamentSummary(tables, row) {
    return [`Lv.${row.lv ?? 0}`, quality(tables, row.quality), `${row.grade ?? 0} 星`]
}
// What the tables allow for this item: levels with a main attribute, stars of
// its rarity and the qualities any of its recipes can produce.
export function ornamentRange(tables, row) {
    const config = tables.find('accessory', row.id)
    if (!config) return null
    const attributes = new Set(
        tables
            .get('accessory_main')
            .filter((main) => main.groupId === config.mainAttr)
            .map((main) => main.level),
    )
    const levels = tables
        .get('accessory_level')
        .filter((level) => level.accessoryId === row.id && attributes.has(level.level))
        .map((level) => level.level)
    const stars = tables
        .get('accessory_upgrade')
        .filter((star) => star.rarity === config.rarity)
        .map((star) => star.grade)
    const qualities = tables
        .get('accessory_customed')
        .filter((recipe) => recipe.accessoryId === row.id)
        .flatMap((recipe) => configured(recipe.quality))
    return {
        levels: new Set(levels),
        stars: new Set([0, ...stars]),
        qualities: [...new Set(qualities)].sort((a, b) => a - b),
    }
}
export function ornamentEditFields(tables, row) {
    const range = ornamentRange(tables, row),
        values = { level: row.lv ?? 0, quality: row.quality ?? 0, star: row.grade ?? 0, locked: !!row.lock }
    if (!range?.levels.size) return { values, fields: [], editable: false }
    const options = range.qualities.map((id) => ({ id, name: quality(tables, id), enabled: true }))
    if (!range.qualities.includes(values.quality))
        options.push({
            id: values.quality,
            name: `保留原值 · ${quality(tables, values.quality)}`,
            enabled: false,
            reason: '不在当前配置中',
        })
    return {
        values,
        fields: [
            { key: 'level', label: '等级', type: 'number', min: 0, max: Math.max(...range.levels) },
            { key: 'quality', label: '品质', type: 'select', options },
            { key: 'star', label: '星级', type: 'number', min: 0, max: Math.max(...range.stars) },
            { key: 'locked', label: '锁定', type: 'boolean' },
        ],
        editable: true,
    }
}
export function applyOrnamentEdits(tables, row, changes, check) {
    const range = ornamentRange(tables, row)
    if (Object.hasOwn(changes, 'level')) {
        check(range.levels.has(changes.level), `装备等级应为 0 至 ${Math.max(...range.levels)}`)
        row.lv = changes.level
    }
    if (Object.hasOwn(changes, 'quality')) {
        check(range.qualities.includes(changes.quality), '该装备没有这种品质')
        row.quality = changes.quality
    }
    if (Object.hasOwn(changes, 'star')) {
        check(range.stars.has(changes.star), `装备星级应为 0 至 ${Math.max(...range.stars)}`)
        try {
            ornamentEntryEffects(tables, [{ ...row, grade: changes.star }])
        } catch (error) {
            if (!Number.isInteger(error.code)) throw error
            check(false, '该星级的词条效果暂不支持')
        }
        row.grade = changes.star
    }
    if (Object.hasOwn(changes, 'locked')) {
        check(typeof changes.locked === 'boolean', '锁定状态无效')
        row.lock = changes.locked
    }
}
