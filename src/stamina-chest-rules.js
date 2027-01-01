import { ErrorCode } from './error-codes.js'
import { giftBagSpace } from './gift-capacity.js'
import { campaignReceiptMillis } from './solo-campaign-time.js'
import { ensure } from './handlers/common.js'

const chestFilters = new WeakMap()
export function chestsFor(tables, kind, id) {
    const rows = tables.get('stamina_chest_drop')
    let groups = chestFilters.get(rows)
    if (!groups) {
        groups = new Map()
        for (const row of rows) {
            const matches = groups.get(row.worldFilter)
            if (matches) matches.push(row)
            else groups.set(row.worldFilter, [row])
        }
        chestFilters.set(rows, groups)
    }
    return groups.get(kind + '|' + id) ?? []
}

// pageDungeonReward and the repeat page prepend a single share to the
// configured options. The weekly and first-free restrictions are additional.
const multipliers = new WeakMap()
export function requireChestMultiplier(tables, chest, times) {
    if (times === 1) return
    ensure(
        Number.isSafeInteger(times) && times > 1 && chest.multimes === 1,
        'Invalid stamina chest multiplier',
        ErrorCode.StaminaBoxTimesInvalid,
    )
    let allowed = multipliers.get(tables)
    if (!allowed) {
        const rows = tables.get('game').filter((r) => r.title === 'DUNGEON_ENTRUST_STAMINA_REWARD')
        const values = String(rows[0]?.value ?? '').split('|')
        ensure(
            rows.length === 1 && values.every((v) => /^[1-9]\d*$/.test(v) && Number(v) <= 4096),
            'Invalid stamina chest multiplier configuration',
            ErrorCode.GameConfig,
        )
        allowed = new Set(values.map(Number))
        multipliers.set(tables, allowed)
    }
    ensure(allowed.has(times), 'Unsupported stamina chest multiplier', ErrorCode.StaminaBoxTimesInvalid)
}

// StaminaChestData.GetIsAlive uses a strict upper boundary. A closed
// receipt is handled by the caller before the expiry check.
export function chestPausedSeconds(run, now) {
    const open = run.chest_pause_at_ms
    const total = run.chest_paused_ms ?? 0
    ensure(
        Number.isSafeInteger(total) && total >= 0 && (open === undefined || (Number.isSafeInteger(open) && open >= 0)),
        'Invalid chest pause time',
        ErrorCode.GameConfig,
    )
    // multiDungeonState.checkDungeonGetReward subtracts two server-second
    // timestamps while paused. Rounding the difference instead would let
    // a live chest expire if the pause started in its final partial second.
    // Never persist this provisional display value as a completed interval.
    const at = run.chest_claimed || run.chest_given_up ? undefined : now
    const pending = open === undefined || at === undefined ? 0 : Math.max(0, at - Math.floor(open / 1000))
    const seconds = Math.floor(total / 1000) + pending
    ensure(Number.isSafeInteger(seconds) && seconds <= 0xffffffff, 'Invalid chest pause seconds', ErrorCode.GameConfig)
    return seconds
}
export function chestDeadline(run, chest, now) {
    const start = run.chest_ready_time ?? run.end_time
    ensure(
        Number.isSafeInteger(start) &&
            start > 0 &&
            Number.isSafeInteger(chest.time) &&
            chest.time > 0 &&
            Number.isSafeInteger(start + chest.time),
        'Malformed stamina chest deadline',
        ErrorCode.GameConfig,
    )
    return start + chest.time + chestPausedSeconds(run, now)
}
export const previewsEquipment = (preview) => /(?:^|\|)(?:15|33)#/.test(preview)

export function requireEquipmentSpace(c) {
    // HasEnoughInventorySpace checks for one free slot, not room for every preview reward.
    ensure(
        giftBagSpace(c.tables, c.state, 'BAG_LIMIT_ACCESSORY').free > 0,
        'Equipment inventory is full',
        ErrorCode.OrnamentBagFull,
    )
}

// Manual and automatic claims use the same chest preview. Keep this after
// receipt lookup and separate from the deadline check used by give-up.
export function requireChestClaim(c, run, chest) {
    requireChestTime(run, chest, c.now)
    if (c.state.sharedTeamRun) return
    if ((chest.checkBagLimit ?? c.worldGridActive) && previewsEquipment(chest.rewardDisplay)) requireEquipmentSpace(c)
}

export function requireChestTime(run, chest, now) {
    ensure(Number.isSafeInteger(now) && now >= 0, 'Invalid stamina chest clock', ErrorCode.GameConfig)
    ensure(now < chestDeadline(run, chest, now), 'Stamina chest expired', ErrorCode.StaminaBoxExpired)
}

// The server can reconstruct a completed encounter on reconnect. It must
// not republish the expired chest as a live actor or infer a paid receipt.
export function unclaimedChestExpired(run, chest, now) {
    return (
        now !== undefined &&
        !!run.battle_complete &&
        !run.chest_claimed &&
        !run.chest_given_up &&
        now >= chestDeadline(run, chest, now)
    )
}

export function finishChestPause(run, atMs) {
    if (run.chest_pause_at_ms === undefined) return
    run.chest_paused_ms = (run.chest_paused_ms ?? 0) + Math.max(0, atMs - run.chest_pause_at_ms)
    delete run.chest_pause_at_ms
}

// 9974 times is the paid reward quantity. The type-4 chest counter and
// 9609 instead report a single opening, even for a three-share payment.
export function recordChestClaim(c, run, shares) {
    finishChestPause(run, campaignReceiptMillis(c))
    run.chest_claimed = true
    run.claim_times = shares
    run.chest_claimed_at = c.now
}
