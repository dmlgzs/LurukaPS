import policy from '../configs/jiyi-pavillion-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { parseRewards } from './rewards.js'
import { tableExportManifest } from './table-source.js'

export const COIN = 1101
export const SLOT_DISH = 999
export const PERIODS = policy.periodsPerRound
const numbers = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)
const valid = (value, message) => ensure(value, message, ErrorCode.JiyiPavillionConfig)
const byId = (rows) => new Map(rows.map((row) => [row.id, row]))
const grouped = (rows, owner, level) => {
    const result = new Map()
    for (const row of rows) {
        if (!result.has(row[owner])) result.set(row[owner], new Map())
        result.get(row[owner]).set(row[level], row)
    }
    return result
}

function constant(tables, title) {
    return tables.get('game').find((row) => row.title === title)?.value
}
function build(tables, levels) {
    const table = (name) => tables.get('jiyi_pavillion_' + name),
        activities = tables.get('game_events').filter((row) => row.type === 160),
        rounds = byId(table('round')),
        [lamp, lampLimit] = numbers(constant(tables, 'JIYI_PAVILLION_FEE_LIMIT')),
        lampGrants = numbers(constant(tables, 'JIYI_PAVILLION_ADMISSION_FEE_GRANT')),
        conditions = new Map(table('condition').map((row) => [row.id, numbers(row.conditionType)]))
    valid(activities.length === 1, 'Pavilion activity is missing or ambiguous')
    valid(rounds.size && rounds.has(rounds.size) && lamp && lampLimit && lampGrants.length === 7, 'Pavilion constants')
    const building = [...conditions.values()].find(([kind]) => kind === 16001)?.[1]
    valid(building, 'Pavilion building identity')
    return {
        activity: activities[0],
        guide: Number(constant(tables, 'JIYI_PAVILLION_TASK_GUIDE')),
        initialItems: parseRewards(constant(tables, 'JIYI_PAVILLION_INITIAL_ITEM')),
        building,
        levels: byId(levels),
        rounds,
        lamp: { id: lamp, limit: lampLimit, grants: lampGrants },
        conditions,
        dishes: byId(table('dish')),
        dishLevels: grouped(table('dish_upgrade'), 'food_id', 'food_level'),
        staffs: new Map(
            table('staff')
                .filter((row) => row.position)
                .map((row) => [row.id, row]),
        ),
        staffLevels: grouped(table('staff_upgrade'), 'staff_id', 'staff_level'),
        // One keyed list per wire slot type: 1 to 4 are positions, 999 the menu.
        slots: new Map([
            ...[1, 2, 3, 4].map((type) => [
                type,
                table('staff_slot')
                    .filter((row) => row.type === type)
                    .map((row) => ({ id: row.id, condition: row.condition, initial: row.default_staff })),
            ]),
            [
                SLOT_DISH,
                table('dish_slot').map((row) => ({
                    id: row.id,
                    condition: row.unlock_condition,
                    initial: row.defaultDish,
                })),
            ],
        ]),
        guests: byId(table('special_guest')),
        guestLevels: grouped(table('special_guest_upgrade'), 'guest_id', 'level'),
        normalGuests: table('normal_guest'),
        explores: byId(table('explore')),
        exploreLevels: grouped(table('explore_upgrade'), 'level_id', 'level'),
        events: table('explore_event'),
        stories: byId(table('story_section')),
        combo: table('combo'),
        skills: byId(table('skill')),
        effects: byId(table('skill_effect')),
        buffs: byId(table('skill_buff')),
        drops: byId(table('skill_drop')),
    }
}

// The 1.0 export has no pavilion levels. Everything stays closed without them.
const models = new WeakMap()
export function jiyiModel(tables) {
    if (models.has(tables)) return models.get(tables)
    const names = tableExportManifest(tables)?.names
    let model = null
    if (!names || names.has('jiyi_pavillion_level')) {
        const levels = tables.get('jiyi_pavillion_level') ?? []
        if (levels.length)
            try {
                model = build(tables, levels)
            } catch (error) {
                if (![ErrorCode.JiyiPavillionConfig, ErrorCode.GameConfig].includes(error.code)) throw error
                console.warn('[jiyi-pavillion] ' + JSON.stringify({ reason: error.message }))
            }
    }
    models.set(tables, model)
    return model
}

const count = (rows, test) => Object.values(rows).filter(test).length
const guestLevel = (ledger, id) => ledger.guests[id]?.level ?? 0
export const unlockedSlots = (model, state, ledger, type) =>
    (model.slots.get(type) ?? []).filter((slot) => jiyiCondition(model, state, ledger, slot.condition))

// The current value of one condition token list, and the value it requires.
export function jiyiProgress(model, state, ledger, [kind, a, b, d]) {
    switch (kind) {
        case 2004:
            return [state.player.basic_info.lv, a]
        case 16001:
            return [a === model.building ? ledger.level : 0, b]
        case 16002: {
            const { id, step } = ledger.round
            return [Number(id > a || (id === a && step >= b)), 1]
        }
        case 16003:
            return [ledger.dishes[a] ?? 0, b]
        case 16004:
            return [unlockedSlots(model, state, ledger, SLOT_DISH).length, a]
        case 16005:
            return [ledger.staffs[a] ?? 0, b]
        case 16006:
            return [unlockedSlots(model, state, ledger, a).length, b]
        case 16007:
            return [ledger.operate.sales, a]
        case 16009:
            return [guestLevel(ledger, a), b]
        case 16010:
            return [ledger.explore.entries[a]?.trips ?? 0, d]
        case 16011:
            return [ledger.operate.count, a]
        case 16012:
            return [ledger.explore.invites, b]
        case 81408:
            return [count(ledger.dishes, (level) => level >= b), a]
        case 81409:
            return [
                Object.entries(ledger.staffs).filter(
                    ([id, level]) => level >= b && (d === undefined || model.staffs.get(Number(id))?.position === d),
                ).length,
                a,
            ]
        case 81410:
            return [count(ledger.guests, (guest) => guest.level >= b), a]
        case 81411:
            return [count(ledger.explore.entries, (entry) => entry.passed && entry.level >= b), a]
        default:
            return [0, Infinity]
    }
}
export function jiyiCondition(model, state, ledger, id) {
    if (!id) return true
    const tokens = model.conditions.get(id)
    if (!tokens) return false
    const [value, target] = jiyiProgress(model, state, ledger, tokens)
    return value >= target
}
export const conditionList = (model, state, ledger, text) =>
    numbers(text).every((id) => jiyiCondition(model, state, ledger, id))

// A run of kind "jiyi" is keyed by its exploration place.
const routes = new WeakMap()
export function jiyiExploreRoute(tables, id) {
    if (!routes.has(tables)) routes.set(tables, new Map())
    const cache = routes.get(tables)
    if (cache.has(id)) return cache.get(id)
    const explore = jiyiModel(tables)?.explores.get(id),
        dungeon = explore && tables.find('dungeon', explore.dungeon_id),
        map = policy.exploreScenes[id],
        scene = map && tables.find('dungeon_scene', map),
        city = map && tables.find('world_city', map),
        points = tables.get('world_borthpos').filter((row) => row.cityId === map && row.mainPoint === 1)
    ensure(explore && dungeon, 'Exploration dungeon is unavailable', ErrorCode.DungeonConfNotExist)
    ensure(
        city?.type === 2 &&
            scene?.mapId === map &&
            points.length === 1 &&
            scene.victoryCondition === dungeon.victoryCondition,
        'Exploration scene is unavailable',
        ErrorCode.InstanceSceneConfNotExist,
    )
    const route = { entrust: explore, dungeon, scene, city, point: points[0], chest: null, jiyi: explore }
    cache.set(id, route)
    return route
}
