import { ErrorCode } from './error-codes.js'
import { giftBagLimit, giftBagSpace } from './gift-capacity.js'
import { ensure } from './handlers/common.js'

// LOCAL: mail stores accessory generation rows (33), not granted instances (15).
function bag(row) {
    if (row.itemtype === 9) return 'BAG_LIMIT_SOULESSENCE'
    if (row.itemtype === 33) return 'BAG_LIMIT_ACCESSORY'
}

// Each bag fills independently. Other rewards occur exactly once in the first
// envelope. The producer validates row bounds before allocating any mail IDs.
export function splitEquipmentMail(tables, items) {
    const parts = [[]],
        bags = new Map()
    for (const item of items) {
        const key = bag(item)
        if (!key) {
            parts[0].push({ ...item })
            continue
        }
        if (!bags.has(key)) bags.set(key, { limit: giftBagLimit(tables, key), used: 0, part: 0 })
        const cursor = bags.get(key)
        let left = item.itemnum
        while (left > 0) {
            const itemnum = Math.min(left, cursor.limit - cursor.used)
            const part = (parts[cursor.part] ??= [])
            part.push({ ...item, itemnum })
            left -= itemnum
            cursor.used += itemnum
            if (cursor.used === cursor.limit) {
                cursor.part++
                cursor.used = 0
            }
        }
    }
    return parts
}

// A normal mail stays atomic even when the bag is nearly full. Only a
// historically impossible-to-fit mail can keep a smaller partial remainder.
export function planMailClaim(tables, state, mail, items) {
    if (!items.some(bag)) return { take: items }
    const bags = new Map()
    for (const item of items) {
        const key = bag(item)
        if (!key) continue
        ensure(
            Number.isSafeInteger(item.itemnum) && item.itemnum > 0 && item.itemnum <= 1000,
            'Invalid mail equipment quantity',
            ErrorCode.MailConfigError,
        )
        if (!bags.has(key)) bags.set(key, { ...giftBagSpace(tables, state, key), total: 0 })
        bags.get(key).total += item.itemnum
    }
    const sizes = [...bags.values()]
    if (sizes.every((b) => b.total <= b.free)) return { take: items }
    if (!mail.partialEquipmentClaim && !sizes.some((b) => b.total > b.limit)) return null
    if (!sizes.some((b) => b.free > 0)) return null
    const take = [],
        remaining = []
    for (const item of items) {
        const b = bags.get(bag(item))
        if (!b) {
            take.push(item)
            continue
        }
        const count = Math.min(b.free, item.itemnum)
        if (count) take.push({ ...item, itemnum: count })
        if (count < item.itemnum) remaining.push({ ...item, itemnum: item.itemnum - count })
        b.free -= count
    }
    return { take, remaining }
}
