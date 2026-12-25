import { appearanceCatalog } from './appearance.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { gmRosterCatalogue } from './gm-roster-catalogue.js'

const ONCE = '每位玩家只能拥有一份，已拥有时不会重复发放。'
const TASK_WARNING = '任务物品会直接改变任务道具数量，可能影响任务进度或让任务提前满足条件，请谨慎发放。'

function constant(tables, title) {
    const value = Number(tables.get('game').find((row) => row.title === title)?.value)
    ensure(Number.isSafeInteger(value) && value > 0, `Missing resource limit ${title}`, ErrorCode.GameConfig)
    return value
}
const byField =
    (table, name = (row) => row.name) =>
    (tables) =>
        tables.get(table).map((row) => ({ id: row.id, name: name(row), rarity: row.rarity }))

// A few readings have no title anywhere in the tables; show how the text begins.
const opening = (text) =>
    String(text ?? '')
        .replace(/<[^>]*>/g, '')
        .replace(/^[\s….]+/, '')
        .split('\n')[0]
        .slice(0, 20)

// Every reward type the panel can grant directly or attach to a mail. Default
// appearances the client treats as always available are left out, because
// granting them has no effect.
const types = [
    { id: 3, name: '物品', group: '常用', rows: byField('common_item') },
    { id: 10, name: '货币', group: '常用', rows: byField('currency') },
    {
        id: 1,
        name: '角色',
        group: '常用',
        maximum: () => 1,
        rows: (tables) => {
            const { heroes } = gmRosterCatalogue(tables, 'heroes')
            return byField('hero')(tables).filter((row) => heroes.includes(row.id))
        },
    },
    {
        id: 5,
        name: '奇波',
        group: '常用',
        maximum: (tables) => constant(tables, 'PET_BOX_NUM') * constant(tables, 'PET_BOX_LIMIT'),
        rows: (tables) => {
            const { pets } = gmRosterCatalogue(tables, 'pets')
            return byField('pet')(tables).filter((row) => pets.includes(row.id))
        },
    },
    { id: 9, name: '灵子', group: '常用', maximum: () => 1000, rows: byField('soulessence') },
    {
        id: 33,
        name: '装备',
        group: '常用',
        maximum: () => 1000,
        note: '同名装备有多种生成配方，品质按所选配方的概率随机。',
        rows: (tables) =>
            tables.get('accessory_customed').map((row) => {
                const accessory = tables.find('accessory', row.accessoryId)
                ensure(accessory, 'Unknown custom ornament', ErrorCode.OrnamentConfFail)
                const qualities = String(row.quality)
                    .split('|')
                    .map((entry) => entry.split('#').map(Number))
                    .filter(([, weight]) => weight > 0)
                    .map(([quality]) => quality)
                const low = Math.min(...qualities),
                    high = Math.max(...qualities)
                return {
                    id: row.id,
                    name: accessory.name,
                    rarity: accessory.rarity,
                    detail: `品质 ${low === high ? low : `${low}–${high}`}`,
                }
            }),
    },
    {
        id: 14,
        name: '奇波蛋',
        group: '常用',
        maximum: (tables) => constant(tables, 'PET_EGG_LIMITS'),
        rows: byField('pet_egg'),
    },
    { id: 25, name: '骑鞍', group: '收藏与外观', once: true, rows: byField('mount_saddle') },
    { id: 41, name: '载具', group: '收藏与外观', once: true, rows: byField('vehicle') },
    {
        id: 39,
        name: '角色皮肤',
        group: '收藏与外观',
        once: true,
        rows: (tables) =>
            [...appearanceCatalog(tables).skins.values()]
                // clothingid == hero is the base look that comes with the hero.
                .filter((row) => row.clothingid !== row.hero)
                .map((row) => ({
                    id: row.clothingid,
                    name: row.name,
                    rarity: row.rarity,
                    detail: tables.find('hero', row.hero)?.name,
                })),
    },
    {
        id: 34,
        name: '服装',
        group: '收藏与外观',
        once: true,
        rows: (tables) => {
            const { clothes, defaults } = appearanceCatalog(tables)
            return [...clothes.values()]
                .filter((row) => !defaults.some((item) => item.id === row.id))
                .map((row) => ({ id: row.id, name: row.nameF || row.nameM, rarity: row.rarity, detail: row.TypeDesc }))
        },
    },
    {
        id: 37,
        name: '奇波皮肤',
        group: '收藏与外观',
        once: true,
        rows: (tables) =>
            tables
                .get('pet_skin')
                .filter((row) => row.isNormal !== 1)
                .map((row) => ({
                    id: row.id,
                    name: row.name,
                    rarity: row.rarity,
                    detail: tables.find('pet', row.kiboId)?.name,
                })),
    },
    { id: 40, name: '宿舍装扮', group: '收藏与外观', once: true, rows: byField('home_dorm_item') },
    {
        id: 26,
        name: '名片装扮',
        group: '收藏与外观',
        once: true,
        rows: byField('playercard_dress', (row) => row.itemName || row.name),
    },
    {
        id: 17,
        name: '称号',
        group: '收藏与外观',
        once: true,
        // special marks the two empty titles.
        rows: (tables) =>
            tables
                .get('player_title')
                .filter((row) => row.special !== 1)
                .map((row) => ({ id: row.id, name: row.itemName || row.name, rarity: row.itemRarity ?? row.rarity })),
    },
    {
        id: 28,
        name: '图鉴读物',
        group: '收藏与外观',
        once: true,
        rows: (tables) => {
            const series = new Map(
                tables.get('library_series').flatMap((row) =>
                    String(row.subId)
                        .split('|')
                        .map((id) => [Number(id), row.name]),
                ),
            )
            return tables.get('library_readings').map((row) => ({
                id: row.id,
                name: [series.get(row.id), row.subTitle].filter(Boolean).join(' · ') || opening(row.detail),
                detail: row.chapter,
            }))
        },
    },
    {
        id: 13,
        name: '家园建筑',
        group: '其他',
        rows: (tables) =>
            tables.get('home_building').map((row) => ({ id: row.id, name: row.name, detail: `${row.level} 级` })),
    },
    { id: 20, name: '任务物品', group: '其他', maximum: () => 99, warning: TASK_WARNING, rows: byField('task_item') },
]
const definitions = new Map(types.map((type) => [type.id, type]))
export const adminResourceTypes = Object.freeze(types.map((type) => type.id))

export function adminResourceTypeInfo(tables) {
    return types.map(({ id, name, group, once = false, maximum, note, warning }) => ({
        id,
        name,
        group,
        maximum: once ? 1 : (maximum?.(tables) ?? null),
        note: note ?? (once ? ONCE : ''),
        warning: warning ?? '',
    }))
}
export function adminResourceRows(tables, type) {
    const { name: label, rows } = definitions.get(type)
    return rows(tables).map(({ id, name, rarity, detail }) => ({
        type,
        id,
        name: name || `未命名 · ${id}`,
        rarity: rarity ?? 0,
        typeLabel: label,
        categoryName: detail ? `${label} · ${detail}` : label,
    }))
}
