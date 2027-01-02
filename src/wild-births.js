import { randomInt } from 'node:crypto'
import policy from '../configs/wild-birth-policy.json' with { type: 'json' }
import { nextWorldDailyBoundary } from './world-daily-collections.js'
import { configuredEnemyGroupAppearance } from './world-enemy-appearance.js'
import { worldSearchVisible } from './world-search-visible.js'
import { readDraftField } from './dirty-rows.js'
import { explorationBonus } from './exploration-bonus.js'
import { worldView, putWorld } from './world-object-draft.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const models = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
ensure(
    policy.source === 'LOCAL' &&
        policy.version === 1 &&
        typeof policy.enabled === 'boolean' &&
        policy.cycle === 'daily-first-life-then-once' &&
        policy.scope === 'account-day-class-type' &&
        policy.slot === 'one-uniform-eligible-visible-member',
    'Invalid wild birth policy',
    ErrorCode.GameConfig,
)

function pairs(text) {
    const items = new Map()
    for (const pair of String(text ?? '')
        .split('|')
        .filter(Boolean)) {
        const [id, weight, ...extra] = pair.split('#').map(Number)
        if (extra.length || !uint(id) || !uint(weight) || items.has(id)) return new Map()
        items.set(id, weight)
    }
    return items
}
function pool(text) {
    const items = pairs(text)
    let total = 0
    for (const weight of items.values()) total += weight
    return total && uint(total) ? { items, total } : null
}
function choose(pool, roll) {
    if (!pool) return 0
    let draw = roll(pool.total)
    for (const [id, weight] of pool.items) {
        if (draw < weight) return id
        draw -= weight
    }
    return 0
}
// A species without an appearance does not gain it from exploration.
function raised(pool, odds) {
    if (!pool || !odds) return pool
    const items = new Map()
    let total = 0
    for (const [id, weight] of pool.items) {
        const next = weight && weight + (odds.get(id) ?? 0)
        items.set(id, next)
        total += next
    }
    return { items, total }
}
function model(tables) {
    if (models.has(tables)) return models.get(tables)
    const game = new Map(tables.get('game').map((row) => [row.title, row.value]))
    const index = {
        maps: new Set(
            String(game.get('PET_SPECIAL_MAP') ?? '')
                .split('|')
                .map(Number),
        ),
        normal: pairs(game.get('SPECIAL_KIBO_NORMAL_NUM_MAX')),
        boss: pairs(game.get('SPECIAL_KIBO_BOSS_NUM_MAX')),
        stars: new Set(tables.get('pet_color').map((row) => row.starcolorId)),
        packs: new Map(),
        fixed: new Map(),
    }
    models.set(tables, index)
    return index
}
function candidate(tables, index, packId) {
    if (index.packs.has(packId)) return index.packs.get(packId)
    const pack = tables.find('enemy_pack', packId),
        enemy = pack && tables.find('enemy', pack.enemyId)
    let result = null
    if (
        enemy?.petId > 0 &&
        enemy.petCategory !== 30 &&
        pack.specialCreateType !== 1 &&
        pack.ECampType !== 2 &&
        pack.uncatchableType !== 1
    ) {
        const pet = tables.find('pet', enemy.petId),
            boss = pack.RefreshLimitType === 1
        const source = boss ? tables.find('pet_special_boss_prob', enemy.id) : pet
        if (pet && source && (!boss || source.petid === pet.id)) {
            const daily = pool(boss ? source.petProb : source.petDailyRefreshProb),
                once = pool(source.petOnceRefreshProb)
            if (daily || once)
                result = {
                    daily,
                    once,
                    kind: boss ? 'boss' : 'normal',
                    colors: pool(pet.petSpecialWeight),
                    stars: pool(pet.petColorParam),
                    allowed: new Set(String(pet.petSpecial).split('|').map(Number)),
                }
        }
    }
    index.packs.set(packId, result)
    return result
}

// One batch belongs to a single transaction and map. Copy the day index at
// most once, even when hundreds of static groups first become visible.
export function wildBirthBatch(c) {
    const { tables, state, now } = c,
        map = state.world.map_id
    if (!policy.enabled || state.sharedTeamRun || tables.find('world_city', map)?.type !== 1) return
    const index = model(tables)
    if (!index.maps.has(map)) return
    const day = nextWorldDailyBoundary(tables, now),
        old = readDraftField(state, 'wildBirths')
    if (
        !day ||
        (old !== undefined &&
            (old?.version !== 1 ||
                !uint(old.day) ||
                old.day > day ||
                !object(old.maps) ||
                !object(old.normal) ||
                !object(old.boss) ||
                (old.maps[map] !== undefined && !object(old.maps[map]))))
    )
        return
    const roll = c.randomInt ?? randomInt,
        odds = explorationBonus(tables, state)?.odds
    let days = old?.maps[map] ?? {},
        ledger
    function edit() {
        if (!ledger) {
            days = { ...days }
            ledger = { version: 1, day, maps: { ...old?.maps, [map]: days }, normal: {}, boss: {} }
            if (old?.day === day) {
                ledger.normal = { ...old.normal }
                ledger.boss = { ...old.boss }
            }
            state.wildBirths = ledger
        }
        return ledger
    }
    return (row, record, rebirth = false) => {
        if (
            row.cityId !== map ||
            row.isstory ||
            row.fsm ||
            row.blueprint ||
            row.statusReward ||
            row.referObject ||
            record?.expand_data?.dynamic_obj ||
            record?.active === false ||
            record?.complete
        )
            return
        const previous = days[row.id]
        if (previous !== undefined && (!rebirth || !uint(previous) || previous > day)) return
        const random = record?.expand_data?.random_battle_group
        const groupId = random?.record_group_id ?? row.expandId,
            group = tables.find('world_enemy_group', groupId)
        if (!group || group.appearCondition || (!random && configuredEnemyGroupAppearance(tables, groupId))) return
        const packs = String(group.enemyList).split('|').map(Number)
        const visible = random?.world_indexes ?? packs.slice(0, group.displayCount).map((_, i) => i)
        const eligible = []
        for (const slot of visible) {
            const spec = candidate(tables, index, packs[slot])
            if (spec) eligible.push({ slot, spec })
        }
        if (!eligible.length) return
        const { slot, spec } = eligible.length === 1 ? eligible[0] : eligible[roll(eligible.length)]
        // Zero (ordinary) results are also final for this life. A reconnect or
        // a second visibility lease must never become an extra free draw.
        if (previous !== day) {
            edit()
            days[row.id] = day
        }
        const special = choose(raised(previous === day ? spec.once : spec.daily, odds), roll)
        if (!special || !index[spec.kind].has(special)) return
        const count = (ledger ?? old)[spec.kind][special] ?? 0
        if (!uint(count) || count >= index[spec.kind].get(special)) return
        const color = special === 1 || special === 3 ? choose(spec.colors, roll) : 0
        const colorful = special === 4 || special === 5 ? choose(spec.stars, roll) : 0
        if ((special === 1 || special === 3) && (!color || !spec.allowed.has(color))) return
        if ((special === 4 || special === 5) && (!colorful || !index.stars.has(colorful))) return
        edit()[spec.kind][special] = count + 1
        const field = random ? 'random_battle_group' : 'battle_group'
        const data = { ...random, world_indexes: visible, special_index: slot, special_type: special, color, colorful }
        // Current fixed groups can use an empty FObjInfo per declared slot.
        if (!random) data.monsters = packs.map(() => ({}))
        return {
            ...record,
            obj_id: row.id,
            active: true,
            complete: false,
            time: now,
            expand_data: { ...record?.expand_data, [field]: data },
        }
    }
}

export function prepareStaticWildBirths(c) {
    const birth = wildBirthBatch(c)
    if (!birth) return
    const { tables, state } = c,
        map = state.world.map_id,
        index = model(tables)
    if (!index.fixed.has(map)) {
        const rows = tables.get('worldmap_' + map).filter((row) => {
            const spawner = tables.find('world_spawner', row.spawnerId)
            return (
                spawner?.objectType === 50 &&
                !spawner.blueprint &&
                !spawner.fsm &&
                !row.initStatus &&
                !row.initialCompleteState
            )
        })
        index.fixed.set(map, rows)
    }
    const existing = readDraftField(state, 'wildBirths')?.maps[map] ?? {}
    const objects = worldView(state) ?? {}
    for (const row of index.fixed.get(map)) {
        if (existing[row.id] !== undefined) continue
        const key = map + ':' + row.id
        if (objects[key] || !worldSearchVisible(row, undefined, state, { tables })) continue
        const special = birth(row)
        if (special) putWorld(state, key, special)
    }
}
