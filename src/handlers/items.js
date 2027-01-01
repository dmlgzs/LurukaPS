import { readDraftField } from '../dirty-rows.js'
import { useHeroFood } from '../hero-food.js'
import { requireGiftCapacity } from '../gift-capacity.js'
import { ErrorCode } from '../error-codes.js'
import { useMedicine } from '../medicine.js'
import { isEntitlementTicket, useEntitlementTicket } from '../entitlement-tickets.js'
import { ensure, syncPlayer } from './common.js'
import { aggregateCosts, spend, spendCurrency } from '../inventory.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { detectorTarget, consumeDetector } from '../world-detectors.js'
import { isGiftItem, itemGiftRewards } from '../item-gifts.js'
import { rewardSource } from '../reward-source.js'
import { displayRewards } from '../reward-display.js'
import { grantCustomHeroGift } from '../custom-hero-gift.js'
import { syncBattle } from '../battle.js'
import { useManualPetFood } from '../manual-pet-food.js'
import { manualStaminaLimit } from '../stamina.js'
function safeProduct(a, b) {
    const n = a * b
    ensure(Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff, 'Item count overflow')
    return n
}
export function registerItems(on, store) {
    const stamina = (c, items) => {
        const costs = aggregateCosts(items.map((i) => ({ item_id: i.itemid, item_num: i.num })))
        let gain = 0,
            unit
        for (const item of items) ensure(!item.args?.length, 'Unsupported item arguments', ErrorCode.UseItemArgFail)
        for (const [id, count] of costs) {
            const config = c.tables.find('common_item', id)
            ensure(
                config?.type === 100 && config.useType === 16,
                'This consumable type is not implemented',
                ErrorCode.FunctionClosed,
            )
            const [value, maximum] = String(config.useFunction).split('|').map(Number)
            ensure(
                Number.isSafeInteger(value) &&
                    value > 0 &&
                    (maximum === undefined || (Number.isSafeInteger(maximum) && maximum > 0)),
                'Invalid stamina item',
                ErrorCode.GameConfig,
            )
            if (maximum !== undefined)
                ensure(count <= maximum, 'Stamina selection exceeds the item limit', ErrorCode.UseItemArgFail)
            ensure(unit === undefined || unit === value, 'Mixed stamina denominations require separate use')
            unit = value
            gain += safeProduct(value, count)
            ensure(Number.isSafeInteger(gain) && gain <= 0xffffffff, 'Stamina gain overflow')
        }
        const cap = manualStaminaLimit(c.tables)
        const current = Number(c.state.player.attr_infos.attrs.find((a) => a.attr_id === 3)?.attr_val)
        ensure(Number.isSafeInteger(current) && current >= 0, 'Invalid stamina balance', ErrorCode.GameConfig)
        ensure(gain <= cap - current, 'Stamina use would exceed the limit', ErrorCode.StaminaIsMax)
        spend(c.state, costs, 0, c.now)
        const rewards = grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: 3, itemnum: gain }])
        return { rewards }
    }
    const use = (c, items) => {
        ensure(
            Array.isArray(items) && items.length > 0 && items.length <= 100,
            'Invalid use batch',
            ErrorCode.UseItemArgFail,
        )
        let total = 0
        const gifts = [],
            staminaItems = [],
            pointItems = [],
            rewards = []
        for (const request of items) {
            ensure(
                Number.isSafeInteger(request.num) && request.num > 0,
                'Missing use quantity',
                ErrorCode.UseItemSendNumZero,
            )
            ensure(
                Number.isSafeInteger(request.itemid) && request.itemid > 0,
                'Invalid use item',
                ErrorCode.UseItemArgFail,
            )
            total += request.num
            // Local work bound; not claimed to be an official per-request cap.
            ensure(total <= 4096, 'Item use batch exceeds local work limit', ErrorCode.UseItemArgFail)
            const item = c.tables.find('common_item', request.itemid)
            ensure(item, 'Unknown common item', ErrorCode.ItemCannotFound)
            if (isGiftItem(item)) gifts.push({ item, request })
            else if (item.type === 100) staminaItems.push(request)
            else if (item.useType === 20) {
                ensure(
                    item.type === 520 &&
                        /^[1-9]\d*$/.test(String(item.useFunction)) &&
                        Number.isSafeInteger(Number(item.useFunction)) &&
                        Number(item.useFunction) <= 0xffffffff,
                    'Invalid technology item',
                    ErrorCode.GameConfig,
                )
                ensure(!request.args?.length, 'Unsupported item arguments', ErrorCode.UseItemArgFail)
                pointItems.push({ request, value: Number(item.useFunction) })
            } else ensure(false, 'This consumable type is not implemented', ErrorCode.FunctionClosed)
        }
        // Validate stock before random draws and never spend newly generated
        // contents to pay another entry in the same request.
        const giftCosts = gifts.length
            ? aggregateCosts(gifts.map(({ request }) => ({ item_id: request.itemid, item_num: request.num })))
            : null
        if (giftCosts) spend(c.state, giftCosts, 0, c.now)
        if (pointItems.length) {
            const costs = aggregateCosts(
                pointItems.map(({ request }) => ({ item_id: request.itemid, item_num: request.num })),
            )
            const gain = pointItems.reduce((sum, { request, value }) => {
                const next = sum + safeProduct(value, request.num)
                ensure(
                    Number.isSafeInteger(next) && next <= 0xffffffff,
                    'Technology item gain overflow',
                    ErrorCode.GameConfig,
                )
                return next
            }, 0)
            spend(c.state, costs, 0, c.now)
            rewards.push(...grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: 205, itemnum: gain }]))
        }
        if (staminaItems.length) rewards.push(...stamina(c, staminaItems).rewards)
        const allowance = { ...readDraftField(c.state, 'dropAllowances') }
        const giftPlans = gifts.map(({ item, request }) =>
            itemGiftRewards(c.tables, item, request, c.randomInt, allowance),
        )
        if (Object.keys(allowance).length) c.state.dropAllowances = allowance
        if (giftPlans.length) requireGiftCapacity(c.tables, c.state, giftPlans)
        let newHero = false
        if (giftPlans.length > 1 && !gifts.some(({ item }) => item.useType === 29)) {
            // Resolve ordinary selections in order with a single GUID scan.
            rewards.push(...grantRewards(c.tables, c.state, giftPlans.flat()))
        } else {
            for (let index = 0; index < giftPlans.length; index++) {
                const plan = giftPlans[index]
                if (gifts[index].item.useType === 29) {
                    const granted = grantCustomHeroGift(c.tables, c.state, plan)
                    rewards.push(...granted.rewards)
                    newHero ||= granted.newHero
                } else rewards.push(...grantRewards(c.tables, c.state, plan))
            }
        }
        // Game dispatch sends the settled inventory, currency, soul and
        // accessory deltas before the ACK. Only a new hero needs a profile.
        if (newHero) {
            c.pushBefore('CSProtoSyncPlayerData', { heros_info: c.state.player.heros_info })
            syncBattle({ ...c, push: c.pushBefore })
        }
        return { rewards: displayRewards(c.tables, rewards), src: rewardSource(c.tables, 'commonItemUse') }
    }
    on('UseItem', (c, r) => {
        const item = c.tables.find('common_item', r.itemid)
        if (item?.useType === 8)
            return r.args?.[0] === 0 || r.args?.[0] === '0' ? useHeroFood(c, r, store) : useManualPetFood(c, r)
        if (isEntitlementTicket(item)) return useEntitlementTicket(c, r, store)
        if (item?.useType === 17) return useMedicine(c, r, store)
        if (item?.useType !== 18) return use(c, [r])
        ensure(r.num === 1 && !r.args?.length, 'Detector use requires one item and no arguments', ErrorCode.ParamError)
        // Local MapObjectDetect caches the target then sends6030 without its
        // includeTaskObjects flag. Admit either native-legal search mode; the
        // callback still uses its local target, not a server-selected object.
        const target = detectorTarget(c.tables, c.state, r.itemid, c.now, {
            includeTaskObjects: true,
            localTarget: true,
        })
        ensure(target > 0, 'No incomplete detector target is available', ErrorCode.ParamError)
        consumeDetector(c, r.itemid)
        // Local MapObjectDetect already knows its target. Its UseItem callback
        // expects Rewards and reuses that cached ID, not an 11075 response.
        return { rewards: [] }
    })
    on('BatchUseItem', (c, r) => use(c, r.items))
    on('ExchangeItem', (c, r) => {
        ensure(Number.isInteger(r.item_num) && r.item_num > 0, 'Invalid exchange quantity')
        ensure(!r.args?.length, 'Exchange arguments are not yet supported', ErrorCode.FunctionClosed)
        const recipes = c.tables
            .get('common_item_change')
            .filter((x) => x.itemId === r.item_id && x.itemType === r.item_type)
        ensure(recipes.length > 0, 'Unknown exchange recipe')
        ensure(
            recipes.length === 1,
            'Ambiguous exchange recipe requires verified selection semantics',
            ErrorCode.FunctionClosed,
        )
        const recipe = recipes[0]
        ensure(Number.isSafeInteger(recipe.itemNum) && recipe.itemNum > 0, 'Invalid recipe cost', ErrorCode.GameConfig)
        const cost = safeProduct(recipe.itemNum, r.item_num)
        const configured = parseRewards(recipe.change)
        ensure(configured.length > 0, 'Recipe has no output', ErrorCode.GameConfig)
        const output = configured.map((x) => ({ ...x, itemnum: safeProduct(x.itemnum, r.item_num) }))
        if (r.item_type === 3) spend(c.state, new Map([[r.item_id, cost]]), 0, c.now)
        else if (r.item_type === 10) spendCurrency(c.state, r.item_id, cost)
        else ensure(false, 'Exchange source category is not implemented', ErrorCode.InvalidProtoID)
        const rewards = grantRewards(c.tables, c.state, output)
        syncPlayer(c)
        return { rewards }
    })
}
