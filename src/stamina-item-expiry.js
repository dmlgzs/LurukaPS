import { editStacks, readBag } from './dirty-rows.js'
import { staminaItemModel } from './stamina-item-lifetime.js'
import { prepareStamina, finishStamina, staminaBalance } from './stamina.js'
import { grantRewards } from './rewards.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import policy from '../configs/stamina-item-expiry-policy.json' with { type: 'json' }

export function staminaItemsDue(tables, state, now) {
    return !!tables.timedStaminaItems && state.nextStaminaItemExpiry > 0 && state.nextStaminaItemExpiry <= now
}

// The next boundary is recorded by grants. Rebuild it once on login to
// admit imported dated stacks. Never date an old permanent GM/reward stack.
export function settleStaminaItems(tables, state, now, login = false) {
    if (!tables.timedStaminaItems || (!login && !staminaItemsDue(tables, state, now))) return
    const { items } = staminaItemModel(tables)
    const expired = []
    const batches = new Map()
    let next = Infinity,
        total = 0
    for (const row of readBag(state.player).items) {
        if (!row.deadtime || !row.itemnum || row.itemtype !== 3) continue
        const spec = items.get(row.itemid)
        if (!spec) continue
        ensure(
            Number.isSafeInteger(row.deadtime) &&
                row.deadtime > 0 &&
                Number.isSafeInteger(row.itemnum) &&
                row.itemnum > 0,
            'Invalid timed stamina stack',
            ErrorCode.GameConfig,
        )
        if (row.deadtime > now) {
            next = Math.min(next, row.deadtime)
            continue
        }
        expired.push(row)
        const gain = spec.amount * row.itemnum
        batches.set(row.deadtime, (batches.get(row.deadtime) ?? 0) + gain)
        total += gain
    }
    if (next === Infinity) delete state.nextStaminaItemExpiry
    else state.nextStaminaItemExpiry = next
    if (!expired.length) return
    ensure(
        policy.overflow === 'credit-full-replacement' && policy.legacy === 'preserve-undated',
        'Unsupported stamina expiry policy',
        ErrorCode.GameConfig,
    )
    // Even an oversized imported/GM stack must not prevent login. Check the
    // entire credit before changing anything. A subsequent login can retry.
    if (!Number.isSafeInteger(total) || total + staminaBalance(tables, state, now).amount > 0x7fffffff) {
        console.warn(
            '[stamina-item-expiry]',
            JSON.stringify({ reason: 'balance-overflow', action: 'retain-expired-stacks', stacks: expired.length }),
        )
        return
    }
    // Do not count time after a conversion that already filled the normal
    // recovery bar. Expiry is neither a player spend nor manual item use.
    for (const [deadline, itemnum] of [...batches].sort(([a], [b]) => a - b)) {
        prepareStamina(tables, state, deadline)
        grantRewards(tables, state, [{ itemtype: 10, itemid: 3, itemnum }])
        finishStamina(tables, state, deadline)
    }
    const expire_items = expired.map((item) => ({ ...item }))
    editStacks(state, (_, write) => {
        for (const row of expired) write(row).itemnum = 0
    })
    return { expire_items, rewards: { rewards: [{ itemtype: 10, itemid: 3, itemnum: total }] } }
}
