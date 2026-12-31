import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { requireClearCurrencyDebt, spendPaidCurrency } from '../paid-currency.js'
import { exchangeOrigin } from '../currency-exchange.js'
import { queueGrantedHeroes } from '../hero-change-sources.js'
import { MallCatalog } from '../mall.js'
import { spend, spendCurrency } from '../inventory.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { registerPayGoods } from '../mall-pay-goods.js'
import { takeRechargePopup } from '../mall-popup.js'
import { mallConditions } from '../mall-conditions.js'
import { mallScheduleOpen } from '../mall-schedule.js'
import { mallReddotUpdate } from '../mall-reddots.js'
export function registerMall(on, tables) {
    const catalog = new MallCatalog(tables),
        drops = new WorldObjectCatalog(tables)
    registerPayGoods(on, catalog)
    on('PlayerMallBuyDiamondGoods', (c, r) => {
        const shop = catalog.shops.get(r.diamond_shop_id),
            goods = catalog.diamond.get(r.diamond_goods_id),
            count = r.buy_count
        ensure(shop, 'Mall shop does not exist', ErrorCode.MallShopNotExist)
        ensure(
            goods && String(shop.goodsList).split('|').map(Number).includes(goods.goodsId),
            'Mall goods do not belong to shop',
            ErrorCode.MallGoodsNotExist,
        )
        ensure(Number.isInteger(count) && count > 0, 'Invalid purchase count', ErrorCode.InvalidArgument)
        ensure(
            !shop.unlockCondition && !shop.timelimit && !goods.specialPrice,
            'Unsupported mall purchase condition',
            ErrorCode.InvalidProtoID,
        )
        const condition = mallConditions(tables, c.state, goods.commonCondition)
        ensure(condition.supported, 'Mall condition type is not implemented', ErrorCode.FunctionClosed)
        ensure(
            condition.processPassed,
            'Mall goods progress condition is not met',
            ErrorCode.MallGoodsDynamicCondInvalid,
        )
        ensure(condition.staticPassed, 'Mall goods static condition is not met', ErrorCode.MallGoodsStaticCondInvalid)
        ensure(
            mallScheduleOpen(tables, goods.timelimit, c.now),
            'Mall goods are unavailable',
            ErrorCode.MallBuyTimeInvalid,
        )
        const period = catalog.window(goods, c.now),
            current = catalog.purchaseCount(false, goods, c.state, period)
        ensure(
            Number.isSafeInteger(current) && current >= 0 && current + count <= 0xffffffff,
            'Invalid purchase counter',
            ErrorCode.MallConfigError,
        )
        ensure(
            goods.goodsNum <= 0 || current + count <= goods.goodsNum,
            'Mall purchase limit',
            ErrorCode.MallGoodsNumLimit,
        )
        for (const cost of parseRewards(goods.costId, true)) {
            const amount = cost.itemnum * count
            if (!amount) continue
            ensure(Number.isSafeInteger(amount) && amount <= 0xffffffff, 'Purchase cost overflow')
            if (cost.itemtype === 3) spend(c.state, new Map([[cost.itemid, amount]]), 0, c.now)
            else {
                ensure(cost.itemtype === 10, 'Unsupported mall currency', ErrorCode.InvalidProtoID)
                if ([901, 902].includes(cost.itemid)) spendPaidCurrency(c.state, amount)
                else {
                    if (cost.itemid === 1) requireClearCurrencyDebt(c.state)
                    spendCurrency(c.state, cost.itemid, amount)
                }
            }
        }
        const output = []
        for (const reward of parseRewards(goods.item)) {
            const quantity = reward.itemnum * count
            ensure(Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 0xffffffff, 'Reward quantity overflow')
            if (goods.autoOpen && reward.itemtype === 3) {
                const item = drops.find('common_item', reward.itemid)
                ensure(
                    item?.type === 5 && /^\d+$/.test(String(item.useFunction)),
                    'Unsupported automatic gift',
                    ErrorCode.InvalidProtoID,
                )
                ensure(quantity <= 512, 'Gift roll limit')
                for (let i = 0; i < quantity; i++) output.push(...drops.drops(Number(item.useFunction), c.randomInt))
            } else output.push({ ...reward, itemnum: quantity })
        }
        ensure(output.length, 'Mall reward is empty', ErrorCode.GameConfig)
        const rewards = grantRewards(tables, c.state, output)
        const mall = (c.state.mall ??= {})
        mall.purchases ??= {}
        mall.purchases[`diamond:${goods.goodsId}`] = {
            period: period.start,
            count: current + count,
        }
        // Game publishes wallet, inventory and soul changes before the ACK.
        queueGrantedHeroes(c, rewards)
        return {
            diamond_shop_id: shop.shopId,
            diamond_goods: catalog.goods(false, goods.goodsId, c.state, c.now),
            diamond_rewards: { rewards },
        }
    })
    on('MallExchangeDiamond', (c, r) => {
        const amount = r.u32
        ensure(Number.isInteger(amount) && amount > 0 && amount <= 0xffffffff, 'Invalid diamond exchange amount')
        // ShopStore already sent the shortfall. Never subtract the existing
        // free balance again or emit a second full player snapshot.
        const { row, output } = exchangeOrigin(c.tables, 10, 1)
        ensure(
            [901, 902].includes(row.itemId) && row.itemNum === 1 && output.itemnum === 1,
            'The client requires direct star conversion',
            ErrorCode.FunctionClosed,
        )
        spendPaidCurrency(c.state, amount)
        const rewards = grantRewards(c.tables, c.state, [{ ...output, itemnum: amount }])
        return { rewards }
    })
    on('PlayerMallBatchGetPayGoodsList', (c, r) => ({
        pay_shop_list: catalog.batchList(true, r.pay_shop_id_list, c.state, c.now),
    }))
    on('PlayerMallGetPayGoodsList', (c, r) => ({
        pay_shop_id: r.pay_shop_id ?? 0,
        pay_goods_id: r.pay_goods_id ?? 0,
        pay_goods_list: catalog.list(true, r.pay_shop_id, r.pay_goods_id, c.state, c.now),
    }))
    on('PlayerMallBatchGetDiamondGoodsList', (c, r) => ({
        diamond_shop_list: catalog.batchList(false, r.diamond_shop_id_list, c.state, c.now),
    }))
    on('PlayerMallGetDiamondGoodsList', (c, r) => ({
        diamond_shop_id: r.diamond_shop_id ?? 0,
        diamond_goods_list: catalog.list(false, r.diamond_shop_id, 0, c.state, c.now),
    }))
    on('PlayerMallGetRechargeDiamond', (c) => catalog.rechargeSnapshot(c.state))
    on('GetRechargePopupData', (c) => takeRechargePopup(c.state))
    on('MallReddotSet', (c, r) => {
        const dots = mallReddotUpdate(catalog, c.state.mall?.reddots, r, c.now)
        if ((r.diamond_reddot?.length ?? 0) || (r.pay_reddot?.length ?? 0)) {
            c.state.mall = { ...c.state.mall, reddots: dots }
            c.pushBefore('SCProtoMallReddotSync', dots)
        } else c.push('SCProtoMallReddotSync', dots)
        return {}
    })
}
