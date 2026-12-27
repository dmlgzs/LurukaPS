// Project only the outgoing CommonItem. Receipts and inventory hold the grant
// once, while the client receives a non-recursive description of each card.
export function displayRewardItem(tables, item) {
    if (item.display_items !== undefined) return item
    const { itemtype, itemid, itemnum } = item
    let sort_arg1, sort_arg2
    if (itemtype === 10) {
        sort_arg1 = tables.find('currency', itemid)?.quality
        sort_arg2 = 0
    } else if (itemtype === 3 || itemtype === 15) {
        const config = tables.find(itemtype === 3 ? 'common_item' : 'accessory', itemid)
        sort_arg1 = config?.rarity
        sort_arg2 = config?.type
    } else return item
    // A missing display hint must not invalidate an already validated grant.
    const card = { itemtype, itemid, itemnum }
    if (Number.isInteger(sort_arg1) && sort_arg1 >= 0) card.sort_arg1 = sort_arg1
    if (Number.isInteger(sort_arg2) && sort_arg2 >= 0) card.sort_arg2 = sort_arg2
    // The instance GUID belongs only to the acquired equipment, not its card.
    return { ...item, ...card, display_items: [card] }
}

export function displayRewards(tables, rewards) {
    return rewards.length ? rewards.map((item) => displayRewardItem(tables, item)) : rewards
}

// 10405 merges ordinary stacks for presentation only. Soul instances are
// synchronized by 5008; the reward card uses the definition, not a bag GUID.
export function cultivationRewardCards(tables, rewards, firstSouls) {
    const stacks = new Map(),
        cards = []
    for (const item of rewards) {
        const { itemtype, itemid, itemnum } = item
        if (itemtype === 9 && firstSouls.has(itemid)) {
            const first = firstSouls.get(itemid)
            firstSouls.set(itemid, false)
            const card = {
                itemtype,
                itemid,
                itemnum,
                sort_arg1: tables.find('soulessence', itemid)?.rarity,
                sort_arg2: 0,
                ...(first === undefined ? {} : { first_get: first }),
            }
            cards.push({ ...card, display_items: [card] })
        } else if ((itemtype === 3 || itemtype === 10) && Object.keys(item).length === 3) {
            const key = itemtype + ':' + itemid
            const previous = stacks.get(key)
            if (previous && previous.itemnum + itemnum <= 0xffffffff) previous.itemnum += itemnum
            else {
                const stack = { ...item }
                stacks.set(key, stack)
                cards.push(stack)
            }
        } else cards.push(item)
    }
    return displayRewards(tables, cards)
}
