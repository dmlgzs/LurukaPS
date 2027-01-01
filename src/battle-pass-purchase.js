import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requireBattlePass } from './battle-pass.js'
import { activateBattlePassEntitlement } from './entitlement-benefits.js'
// The buy page sends the product of its own season row.
const modes = { advancedSdkId: 'advanced', luxurySdkId: 'luxury', upgradeSdkId: 'upgrade' }
const sdkModes = new WeakMap()
export function battlePassPurchaseMode(tables, id) {
    let products = sdkModes.get(tables)
    if (!products) {
        products = new Map()
        // Unrelated monthly/recharge products only read these rows; the full
        // season catalogue is compiled for a real match.
        for (const row of tables.get('battle_pass'))
            for (const field in modes) if (row[field] > 0) products.set(row[field], modes[field])
        sdkModes.set(tables, products)
    }
    return products.get(id) ?? null
}
export function purchaseBattlePass(c, sdk, count, orderId) {
    const mode = battlePassPurchaseMode(c.tables, sdk.id)
    ensure(mode, 'Battle pass purchase product is not configured', ErrorCode.BattlePassConfInvalid)
    ensure(count === 1, 'Battle pass entitlement purchase count must be one')
    ensure(
        typeof sdk.itemId === 'string' && sdk.itemId.length > 0,
        'Invalid battle pass SDK configuration',
        ErrorCode.BattlePassConfInvalid,
    )
    const prepared = requireBattlePass(c),
        { ledger, season } = prepared
    ensure(
        season.row[`${mode}SdkId`] === sdk.id,
        'Battle pass product belongs to another season',
        ErrorCode.BattlePassNotFond,
    )
    const result = activateBattlePassEntitlement(c, mode, prepared)
    ledger.premiumOrders ??= []
    ledger.premiumOrders.push({
        order_id: orderId,
        purchase_sdk_id: sdk.id,
        sdk_item_id: sdk.itemId,
        time: c.now,
        mode,
    })
    return { season_key: result.season_key, sdk_item_id: sdk.itemId, data: result.data }
}
