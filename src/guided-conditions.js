import { readBag, readDraftField, readDraftBranch, trackedRows } from './dirty-rows.js'
import { actorReader } from './roster-index.js'
import { farmWorkSlots } from './farm-work-context.js'
import { petView } from './roster-draft.js'
import { npcDuelConditionValue } from './npc-duel-condition-progress.js'
import { readTable } from './table-source.js'
import { acquiredResourceCount } from './item-acquisition.js'
import { configuration } from './config.js'
import { deliveryKey } from './task-delivery.js'
import { homeGuidedConditionValue } from './home-guided-progress.js'
import { homeKiboProgressValue } from './home-kibo-progress.js'
import { playableStarValue } from './playable-completion-progress.js'

const tableDir = configuration().tables
const table = (name) => readTable(name, tableDir)
const conditions = new Map(table('task_condition').map((row) => [row.id, row]))
const buildingGroups = new Map(table('home_building').map((row) => [row.id, row.groupId]))
const fieldGroups = new Set([2016, 2033])
const commonItemTypes = new Map(table('common_item').map((row) => [row.id, row.type]))
const productRows = new Map(table('products').map((row) => [row.id, row]))
const petGroups = new Map(table('pet_rank').map((row) => [row.petId, row.petGroup]))
const homeKiboTables = { get: table }

// Multiple objectives may read different stack totals from one published
// bag. Only keep IDs used by the current task table. An edit replaces the
// tracked array, and ordinary mutable bags are always read directly.
const stockIds = new Set(
    [...conditions.values()].flatMap((row) => {
        const [kind, id] = String(row.condition).split('|')
        return kind === '12041' ? [Number(id)] : []
    }),
)
const stockByBag = new WeakMap()
function guidedStock(state, id) {
    const items = readBag(state.player)?.items
    if (!items?.length) return 0
    if (!trackedRows(items) || !stockIds.has(id)) {
        let count = 0
        for (const item of items)
            if (item.itemid === id && Number.isSafeInteger(item.itemnum) && item.itemnum > 0) count += item.itemnum
        return count
    }
    let counts = stockByBag.get(items)
    if (!counts) {
        counts = new Map()
        for (const { itemid, itemnum } of items)
            if (stockIds.has(itemid) && Number.isSafeInteger(itemnum) && itemnum > 0)
                counts.set(itemid, (counts.get(itemid) ?? 0) + itemnum)
        stockByBag.set(items, counts)
    }
    return counts.get(id) ?? 0
}

// Resolve only fixed slots declared by the shop. Index configuration once,
// never a player's mutable purchase counts or the inventory remaining after use.
function indexCommonGoods() {
    const slots = new Map(
        table('shop_slot')
            .filter((row) => row.slotType === 1)
            .map((row) => [row.slotId, row.slotParam]),
    )
    const goods = new Map(table('goods').map((row) => [row.goodsId, row.item]))
    const index = new Map()
    for (const shop of table('shop')) {
        for (const slot of new Set(
            String(shop.goodsList || '')
                .split('|')
                .filter(Boolean)
                .map(Number),
        )) {
            const item = goods.get(slots.get(slot))
            if (!item) continue
            for (const reward of String(item).split('|')) {
                const [type, id, quantity] = reward.split('#').map(Number)
                if (type !== 3 || !Number.isSafeInteger(quantity) || quantity <= 0) continue
                const key = `${shop.shopId}:${id}`
                if (!index.has(key)) index.set(key, [])
                index.get(key).push({ key: `${shop.shopId}:${slot}`, quantity })
            }
        }
    }
    return index
}
const commonGoods = indexCommonGoods()

export function guidedKillRule(id) {
    const parts = String(conditions.get(id)?.condition ?? '')
        .split('|')
        .map(Number)
    if (
        parts.length !== 6 ||
        parts[0] !== 12002 ||
        !parts.every(Number.isInteger) ||
        parts.slice(1).some((n) => n < 0) ||
        parts[5] <= 0
    )
        return null
    return { sceneType: parts[1], monsterType: parts[2], groupId: parts[3], monsterId: parts[4], count: parts[5] }
}
export function guidedCollectRule(id) {
    const parts = String(conditions.get(id)?.condition ?? '')
        .split('|')
        .map(Number)
    if (
        parts.length !== 4 ||
        parts[0] !== 12029 ||
        ![3, 13].includes(parts[1]) ||
        !parts.every(Number.isSafeInteger) ||
        parts[2] <= 0 ||
        parts[3] <= 0
    )
        return null
    return { type: parts[1], id: parts[2], count: parts[3] }
}
export function guidedRequirement(id) {
    const kill = guidedKillRule(id)
    if (kill) return kill.count
    const collect = guidedCollectRule(id)
    if (collect) return collect.count
    const cultivated = guidedCultivatedLandRule(id)
    if (cultivated) return cultivated.target
    const param = Number(conditions.get(id)?.param)
    return Number.isInteger(param) && param > 0 ? param : 1
}

// The task-step witness must bind the same cached rule that the ordinary
// predicate executes, rather than an unrelated Tables instance or a wire ID.
export function guidedWorkFoodRule(id) {
    const row = conditions.get(id)
    const parts = String(row?.condition ?? '')
        .split('|')
        .map(Number)
    const categories = parts.length === 2 && parts[0] === 12211
    const dishes = parts.length === 3 && parts[0] === 15013 && Number.isSafeInteger(parts[1]) && parts[1] > 0
    if (!categories && !dishes) return null
    const target = parts.at(-1)
    if (!Number.isSafeInteger(target) || target <= 0 || target !== guidedRequirement(id)) return null
    return { definition: structuredClone(row), target }
}

export function guidedCultivatedLandRule(id) {
    const row = conditions.get(id),
        parts = String(row?.condition ?? '')
            .split('|')
            .map(Number)
    if (
        parts.length !== 2 ||
        parts[0] !== 12066 ||
        !Number.isSafeInteger(parts[1]) ||
        parts[1] <= 0 ||
        parts[1] > 0xffffffff ||
        (row.param !== parts[1] && !(row.param === 0 && parts[1] === 1))
    )
        return null
    return { definition: structuredClone(row), target: parts[1] }
}

export function guidedConditionValue(id, state, context, providedRow) {
    const row = providedRow ?? conditions.get(id)
    if (!row) return 0
    const collect = guidedCollectRule(id)
    if (collect) return Math.min(collect.count, acquiredResourceCount(state, collect.type, collect.id))
    const parts = String(row.condition || '')
        .split('|')
        .map(Number)
    // The last parameter is a star threshold. The task counts a single
    // satisfied condition, not one unit of progress for each star.
    if (parts[0] === 15030 && context?.tables && row.param === 1) {
        const stars = playableStarValue(context.tables, state, parts)
        return Number(stars !== null && stars >= parts[2])
    }
    const npcDuel = npcDuelConditionValue(parts, state)
    if (npcDuel !== null) return Math.min(parts.at(-1), npcDuel)
    const homeTransaction = homeGuidedConditionValue(parts, state)
    if (homeTransaction !== null) return homeTransaction
    if (guidedKillRule(id))
        return context?.taskId !== undefined && context.nodeId !== undefined && context.index !== undefined
            ? (state.taskEvents?.[deliveryKey(state, context.taskId, context.nodeId, context.index)] ?? 0)
            : 0
    // HaveCommonItem checks current bag stock, irrespective of how it was
    // granted. Finished-but-unclaimed production and lifetime craft counts
    // are not owned items. Sum all stacks of the exact configured item ID.
    if (
        parts.length === 3 &&
        parts[0] === 12041 &&
        parts.slice(1).every((value) => Number.isSafeInteger(value) && value > 0)
    )
        return guidedStock(state, parts[1])
    // HomePetStation: pet group, exact pet ID, EStationType, capacity, count.
    // EStationType.Crop=3 counts occupied, placed field-house work slots.
    if (
        parts.length === 6 &&
        parts[0] === 12032 &&
        parts[3] === 3 &&
        [parts[1], parts[2], parts[4]].every((value) => Number.isInteger(value) && value >= 0) &&
        Number.isInteger(parts[5]) &&
        parts[5] > 0
    ) {
        const stationed = new Set()
        const worker = actorReader(petView(state))
        for (const build of readDraftField(readDraftBranch(state, 'home'), 'builds') ?? []) {
            if (build.build_type !== 16 || !build.locate) continue
            for (const [capacity, field] of farmWorkSlots) {
                if (parts[4] && capacity !== parts[4]) continue
                const id = build.auto_info?.[field]
                const pet = worker(id)
                if (
                    pet?.work_status !== 5 ||
                    pet.work_build !== build.guid ||
                    pet.capacity_id !== capacity ||
                    (parts[1] && petGroups.get(pet.config_id) !== parts[1]) ||
                    (parts[2] && pet.config_id !== parts[2])
                )
                    continue
                stationed.add(id)
            }
        }
        return stationed.size
    }
    // conditionNode_50002 checks the configured duel's nonzero success_time.
    // Preparation, entering the arena or losing cannot satisfy the quest.
    if (parts.length === 2 && parts[0] === 50002)
        return Number(state.kiboDuelRecords?.[parts[1]]?.success_time ?? 0) > 0 ? guidedRequirement(id) : 0
    // DungeonEntrustFinish checks the best star count of the configured
    // commission. A mere EnterEntrust request never completes this condition.
    if (
        parts.length === 3 &&
        parts[0] === 13044 &&
        Number.isInteger(parts[1]) &&
        parts[1] > 0 &&
        Number.isInteger(parts[2]) &&
        parts[2] > 0
    )
        return state.entrust?.records?.[parts[1]]?.entrust_star ?? 0
    // CBT3 common_condition 12030 is ActivationPoint. The local server seeds
    // all configured transfer points, so evaluate the configured point ID
    // against that authoritative unlocked-point list.
    if (parts.length === 2 && parts[0] === 12030 && Number.isInteger(parts[1]) && parts[1] > 0)
        return (state.world?.points ?? []).includes(parts[1]) ? 1 : 0
    // CBT3 conditionNode_12027 reads HomeStore buildingBag.used_num by group.
    if (
        parts.length === 3 &&
        parts[0] === 12027 &&
        Number.isInteger(parts[1]) &&
        Number.isInteger(parts[2]) &&
        parts[2] > 0
    ) {
        // The client counts dry and fertile fields from placed home builds.
        if (fieldGroups.has(parts[1]))
            return (readDraftField(readDraftBranch(state, 'home'), 'builds') ?? []).filter(
                (build) => buildingGroups.get(build.build_id) === parts[1],
            ).length
        return (readDraftField(readDraftBranch(state, 'home'), 'inventory') ?? []).reduce(
            (sum, entry) =>
                sum + (buildingGroups.get(entry.build_id) === parts[1] ? Math.max(0, Number(entry.used_num) || 0) : 0),
            0,
        )
    }
    // ShopPurchaseGoods uses the shop, reward type, common-item type, item ID
    // and purchased quantity. Inventory is not a purchase counter: the seeds
    // may already have been sown when the task progress is refreshed.
    if (
        parts.length === 6 &&
        parts[0] === 12033 &&
        parts.slice(1).every((value) => Number.isInteger(value) && value > 0)
    ) {
        const [, shopId, rewardType, itemType, itemId] = parts
        if (rewardType !== 3 || commonItemTypes.get(itemId) !== itemType) return 0
        const purchases = readDraftField(state, 'shopPurchases')
        if (!purchases) return 0
        let total = 0
        for (const { key, quantity } of commonGoods.get(`${shopId}:${itemId}`) ?? []) {
            total += quantity * (purchases[key]?.count ?? 0)
        }
        return total
    }
    // WateringFrequency counts accepted player watering actions. Keep this
    // counter after a crop is harvested, as the task is about completed work.
    if (parts.length === 2 && parts[0] === 13020 && Number.isInteger(parts[1]) && parts[1] > 0)
        return readDraftField(readDraftBranch(state, 'home'), 'manualWaterCount') ?? 0
    // HomeProducts counts output collected from the configured recipe. Jobs
    // still in a production queue do not count as completed food.
    if (
        parts.length === 5 &&
        parts[0] === 12018 &&
        parts.slice(1).every((value) => Number.isInteger(value) && value > 0) &&
        row.formulaId > 0
    ) {
        const recipe = productRows.get(row.formulaId)
        const [, , rewardType, itemId] = parts
        const perCraft = String(recipe?.rewardId || '')
            .split('|')
            .map((entry) => entry.split('#').map(Number))
            .filter(([type, id, count]) => type === rewardType && id === itemId && count > 0)
            .reduce((sum, [, , count]) => sum + count, 0)
        return (
            perCraft * (state.home?.craftCounts?.[row.formulaId] ?? 0) +
            (parts[1] === 10 && rewardType === 3 ? (state.home?.cookCounts?.[itemId] ?? 0) : 0)
        )
    }
    // KiboBoardFoodType counts distinct foods stocked at placed pet tables.
    // A bag item or an empty/removable table does not satisfy this condition.
    if (parts.length === 2 && parts[0] === 12211 && Number.isInteger(parts[1]) && parts[1] > 0) {
        const types = new Set()
        for (const build of state.home?.builds ?? []) {
            if (build.build_type !== 6 || !build.locate) continue
            for (const food of build.pet_canteen?.foods ?? [])
                if (food.itemnum > 0 && commonItemTypes.get(food.itemid) === 355) types.add(food.itemid)
        }
        return types.size
    }
    // KiboBoardFoodNum reads food actually stocked at placed pet tables.
    if (
        parts.length === 3 &&
        parts[0] === 15013 &&
        parts.slice(1).every((value) => Number.isInteger(value) && value > 0)
    )
        return (state.home?.builds ?? []).reduce(
            (total, build) =>
                total +
                (build.build_type === 6 && build.locate
                    ? (build.pet_canteen?.foods ?? [])
                          .filter((food) => food.itemid === parts[1])
                          .reduce((sum, food) => sum + food.itemnum, 0)
                    : 0),
            0,
        )
    // common_condition 12067 is PortableProduction. The table specifies the
    // produced reward type and ID; only settled quick-production output counts.
    if (
        parts.length === 4 &&
        parts[0] === 12067 &&
        [parts[1], parts[2], parts[3]].every((n) => Number.isInteger(n) && n > 0)
    )
        return state.simpleProduced?.[`${parts[1]}:${parts[2]}`] ?? 0
    // BuildingCollectionSituation counts products collected from the configured
    // building recipe. craftCounts advances only when ProductFinish grants the
    // output, so already collected items remain credited after they are used.
    if (
        parts.length === 4 &&
        parts[0] === 13025 &&
        [parts[1], parts[2], parts[3], row.formulaId].every((n) => Number.isInteger(n) && n > 0)
    )
        return state.home?.craftCounts?.[row.formulaId] ?? 0
    if (parts[0] === 12070) return homeKiboProgressValue(homeKiboTables, state, parts) ?? 0
    // common_condition 12040 is HavePet. Its rows identify a pet group,
    // optional exact pet ID (0 means any within the group), and count.
    if (
        parts.length === 4 &&
        parts[0] === 12040 &&
        Number.isInteger(parts[1]) &&
        parts[1] > 0 &&
        Number.isInteger(parts[2]) &&
        parts[2] >= 0 &&
        Number.isInteger(parts[3]) &&
        parts[3] > 0
    )
        return (petView(state) ?? []).filter(
            (p) => petGroups.get(p.config_id) === parts[1] && (!parts[2] || p.config_id === parts[2]),
        ).length
    return 0
}
