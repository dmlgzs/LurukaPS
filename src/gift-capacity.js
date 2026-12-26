import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

export function giftBagLimit(tables, title) {
    const limit = Number(tables.get('game').find((r) => r.title === title)?.value)
    ensure(Number.isSafeInteger(limit) && limit > 0, 'Missing gift capacity ' + title, ErrorCode.GameConfig)
    return limit
}

export function giftBagSpace(tables, state, title) {
    const bag =
        title === 'BAG_LIMIT_SOULESSENCE'
            ? readDraftField(state.player, 'soulessence_infos')?.soulessences
            : (readDraftField(state, 'ornaments') ?? [])
    ensure(Array.isArray(bag), 'Invalid destination bag for ' + title, ErrorCode.GameConfig)
    const limit = giftBagLimit(tables, title)
    return { limit, free: Math.max(0, limit - bag.length) }
}

function checkCapacity(tables, state, amount, title, code) {
    ensure(Number.isSafeInteger(amount) && amount > 0, 'Invalid gift total for ' + title, ErrorCode.GameConfig)
    ensure(amount <= giftBagSpace(tables, state, title).free, 'Insufficient space for gift in ' + title, code)
}

export function requireSoulCapacity(tables, state, amount) {
    checkCapacity(tables, state, amount, 'BAG_LIMIT_SOULESSENCE', ErrorCode.SoulEssenceBagFull)
}

// AccessoryManager.CheckRewardBagLimit counts generated accessories (33)
// and instances (15) together. Count settled outputs, not preview candidates.
export function requireGiftCapacity(tables, state, plans) {
    let souls = 0,
        ornaments = 0
    for (const plan of plans) {
        for (const { itemtype, itemnum } of plan) {
            if (itemtype !== 9 && itemtype !== 15 && itemtype !== 33) continue
            ensure(Number.isSafeInteger(itemnum) && itemnum > 0, 'Invalid gift quantity', ErrorCode.GameConfig)
            if (itemtype === 9) souls += itemnum
            else ornaments += itemnum
        }
    }
    if (souls) requireSoulCapacity(tables, state, souls)
    if (ornaments) checkCapacity(tables, state, ornaments, 'BAG_LIMIT_ACCESSORY', ErrorCode.OrnamentBagFull)
}
