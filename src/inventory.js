import { recordNoviceCounter } from './novice-counters.js'
import { editStacks, trackedRows, changedRows, stackMaximum, readBag } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { syncCurrencyMirrors } from './currency.js'
import { pruneAutoCropShortcuts } from './home.js'
import { observeCurrencySpend, observeItemSpend } from './currency-spending-context.js'
import { requestStateWrite } from './request-writes.js'
const validIdentities = new WeakMap()
function simpleBag(bag) {
    return bag && Object.hasOwn(bag, 'items') && Object.keys(bag).length === 1
}
export function inventoryBefore(bag) {
    return simpleBag(bag) && trackedRows(bag.items) ? bag.items : JSON.stringify(bag)
}
export function inventoryChanged(before, bag) {
    if (!Array.isArray(before)) return before !== JSON.stringify(bag)
    if (simpleBag(bag)) {
        if (before === bag.items) return false
        const keys = changedRows(before, bag.items)
        if (keys) {
            if (before.length !== bag.items.length) return true
            for (const key of keys) if (JSON.stringify(before[key]) !== JSON.stringify(bag.items[key])) return true
            return false
        }
    }
    return JSON.stringify({ items: before }) !== JSON.stringify(bag)
}
// Current5008 applies stack rows by GUID, including zero-count removals.
// Reuse the transaction's existing row journal; unknown edits retain a full bag.
export function inventorySync(before, bag) {
    if (!Array.isArray(before) || !simpleBag(bag)) return bag
    const keys = changedRows(before, bag.items)
    if (!keys) return bag
    const positions = [...keys].map(Number).sort((a, b) => a - b),
        items = []
    for (const i of positions) {
        const row = bag.items[i]
        if (
            !Number.isSafeInteger(i) ||
            i < 0 ||
            !row ||
            row.guid === undefined ||
            (before[i] && (before[i].guid !== row.guid || before[i].itemid !== row.itemid))
        )
            return bag
        items.push(row)
    }
    return { items }
}
export function upgradeInventory(state, publishedItems) {
    // A combat draft can defer opening the bag. Its immutable rows keep
    // their identity across unrelated commits even when the shell changes.
    const items = trackedRows(publishedItems) ? publishedItems : state.player.sbag_infos.items
    if (
        state.inventoryVersion === 1 &&
        typeof state.nextItemGuid === 'string' &&
        validIdentities.get(items) === state.nextItemGuid
    )
        return
    let next = BigInt(state.nextItemGuid ?? '1')
    const max = stackMaximum(items)
    if (max !== undefined) {
        state.nextItemGuid = String(max > 0n && max >= next ? max + 1n : next)
        state.inventoryVersion = 1
        validIdentities.set(items, state.nextItemGuid)
        return
    }
    const used = new Set()
    const allocate = () => {
        while (used.has(String(next))) next++
        ensure(next <= 0xffffffffffffffffn, 'Item identity space exhausted')
        const id = String(next++)
        used.add(id)
        return id
    }
    // Reserve all valid existing identities before repairing missing/duplicate ones.
    for (const item of items) {
        const id = String(item.guid ?? '0')
        if (/^\d+$/.test(id) && BigInt(id) > 0n && BigInt(id) <= 0xffffffffffffffffn) used.add(String(BigInt(id)))
    }
    const seen = new Set()
    for (const item of items) {
        let id = String(item.guid ?? '0')
        if (!/^\d+$/.test(id) || BigInt(id) === 0n || BigInt(id) > 0xffffffffffffffffn || seen.has(String(BigInt(id))))
            id = allocate()
        else id = String(BigInt(id))
        if (item.guid !== id || item.itemtype == null) {
            if (Object.isFrozen(items)) {
                const bag = state.player.sbag_infos
                if (bag.items === items) bag.items = structuredClone(items)
                return upgradeInventory(state)
            }
            item.guid = id
            item.itemtype ??= 3
        }
        seen.add(id)
    }
    for (const id of used) if (BigInt(id) >= next) next = BigInt(id) + 1n
    state.nextItemGuid = String(next)
    state.inventoryVersion = 1
    if (trackedRows(items)) validIdentities.set(items, state.nextItemGuid)
}
export function aggregateCosts(items) {
    ensure(Array.isArray(items) && items.length > 0 && items.length <= 100, 'Invalid item selection')
    const result = new Map()
    for (const item of items) {
        ensure(
            Number.isInteger(item.item_id) && item.item_id > 0 && Number.isInteger(item.item_num) && item.item_num > 0,
            'Invalid item quantity',
        )
        const n = (result.get(item.item_id) || 0) + item.item_num
        ensure(Number.isSafeInteger(n) && n <= 0xffffffff, 'Quantity overflow')
        result.set(item.item_id, n)
    }
    return result
}
export function spend(
    state,
    costs,
    gold = 0,
    now = Math.floor(Date.now() / 1000),
    itemShortage = ErrorCode.ItemNotEnough,
) {
    ensure(Number.isSafeInteger(gold) && gold >= 0, 'Invalid gold cost')
    const view = readBag(state.player).items,
        bag = Object.isFrozen(view) && trackedRows(view) ? view : state.player.sbag_infos.items
    ensure(state.player.basic_info.gold >= gold, 'Insufficient gold', ErrorCode.ItemNotEnough)
    const plan = []
    for (const [id, count] of costs) {
        const stacks = bag
            .filter((i) => i.itemid === id && (!i.deadtime || i.deadtime > now))
            .sort((a, b) => (a.deadtime || Infinity) - (b.deadtime || Infinity))
        ensure(stacks.reduce((n, i) => n + i.itemnum, 0) >= count, 'Insufficient items', itemShortage)
        let left = count
        for (const stack of stacks) {
            const take = Math.min(left, stack.itemnum)
            if (take) plan.push([stack, take])
            left -= take
            if (!left) break
        }
    }
    if (plan.length)
        editStacks(state, (_, write) => {
            for (const entry of plan) {
                const stack = (entry[0] = write(entry[0]))
                stack.itemnum -= entry[1]
            }
        })
    state.player.basic_info.gold -= gold
    if (plan.length) pruneAutoCropShortcuts(state)
    if (gold) syncCurrencyMirrors(state.player)
    if (gold) {
        requestStateWrite(state, 'player.basic_info')
        requestStateWrite(state, 'player.attr_infos')
    }
    if (gold) observeCurrencySpend(state, 2, gold)
    for (const [id, count] of costs) if (count > 0) observeItemSpend(state, id, count)
    // Zero-count entries are retained for delta synchronization; client removes them.
    return plan.map(([stack]) => ({ ...stack }))
}

export function spendCurrency(state, id, amount) {
    // CBT3 proto_errcode/errorCode: 10015 = ErrCodeItemNotEnough (物品不足).
    // Resource shortages are business failures, not malformed requests (1024).
    ensure(Number.isSafeInteger(amount) && amount > 0, 'Invalid currency cost')
    if (id === 1 || id === 2) {
        const key = id === 1 ? 'diamond' : 'gold'
        ensure(state.player.basic_info[key] >= amount, 'Insufficient currency', ErrorCode.ItemNotEnough)
        state.player.basic_info[key] -= amount
        syncCurrencyMirrors(state.player)
        requestStateWrite(state, 'player.basic_info')
        requestStateWrite(state, 'player.attr_infos')
        observeCurrencySpend(state, id, amount)
        return
    }
    const attr = state.player.attr_infos.attrs.find((a) => a.attr_id === id)
    ensure(attr && BigInt(attr.attr_val) >= BigInt(amount), 'Insufficient currency', ErrorCode.ItemNotEnough)
    attr.attr_val = String(BigInt(attr.attr_val) - BigInt(amount))
    requestStateWrite(state, 'player.attr_infos')
    if (id === 3) recordNoviceCounter(state, 'staminaSpent', amount)
    observeCurrencySpend(state, id, amount)
}
export function addItems(state, items, grantedStacks, deadtime = 0) {
    if (state.inventoryVersion !== 1) upgradeInventory(state)
    editStacks(state, (bag, write) => {
        for (const item of items) {
            ensure(
                Number.isInteger(item.itemid) && item.itemid > 0 && Number.isInteger(item.itemnum) && item.itemnum > 0,
                'Invalid reward',
            )
            let current = bag.find((x) => x.itemid === item.itemid && (x.deadtime ?? 0) === deadtime)
            if (!current) {
                const guid = BigInt(state.nextItemGuid)
                ensure(guid <= 0xffffffffffffffffn, 'Item identity space exhausted')
                state.nextItemGuid = String(guid + 1n)
                current = { itemid: item.itemid, itemnum: 0, itemtype: 3, guid: String(guid) }
                if (deadtime) current.deadtime = deadtime
                bag.push(current)
            }
            ensure(current.itemnum + item.itemnum <= 0xffffffff, 'Item count overflow')
            const updated = write(current)
            updated.itemnum += item.itemnum
            grantedStacks?.set(updated.guid, updated)
        }
    })
}
