import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'

// Activity requests 10432 RewardAppShare / 10435 GrowUpShopBuy.
// 10438 GrowUpTouchHead is served by handlers/growup.js, where the shared
// GrowUp activity context and publish helpers live.
//
// Evidence (client 1.0.2.2):
//  · 10432 carries an activity id and answers with cs.Rewards. game_events has
//    eventShare / eventShareQR / eventShareDrop columns but no row configures
//    them, so there is no share reward source to grant. The handler resolves
//    the activity first and then fails with the client's own reward-config code.
//  · 10435 buys a GrowUp shop good. game_events_cul_shop (131 rows) defines the
//    goods and costs, but the GrowUp ledger has no shop currency, purchase
//    limit or sold state, so charging anything would be invented.
export function registerGrowupExtra(on, catalog) {
    on('ActivityRewardAppShare', (c, r) => {
        const id = r.u32 ?? 0
        ensure(Number.isInteger(id) && id > 0, 'Invalid activity id')
        const row = c.tables.get('game_events').find((entry) => entry.id === id)
        ensure(row, 'Unknown activity', ErrorCode.NoActivityConf)
        ensure(catalog.active(row, c.state, c.now), 'Activity is not open', ErrorCode.ActivityNotOpen)
        ensure(
            row.eventShare || row.eventShareDrop,
            'Activity share reward is not configured',
            ErrorCode.ActivityRewardConfNone,
        )
        ensure(false, 'Activity share reward settlement is not modeled', ErrorCode.FunctionClosed)
    })
    on('ActivityGrowUpShopBuyReq', (c, r) => {
        const { row } = catalog.require(c.state, c.now, r.activity_id, [60])
        const goods = c.tables.get('game_events_cul_shop').find((entry) => entry.id === r.good_id)
        ensure(goods, 'Unknown cultivation shop good', ErrorCode.ActivityGrowUpInvalidParam)
        ensure(
            goods.systemId === row.systemId,
            'Cultivation shop good belongs to another activity',
            ErrorCode.ActivityGrowUpInvalidParam,
        )
        ensure(false, 'Cultivation shop currency and limits are not modeled', ErrorCode.GameConfig)
    })
}
