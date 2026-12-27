import { ErrorCode } from './error-codes.js'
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
    const total =
        (run.chest_paused_ms ?? 0) + (open === undefined || now === undefined ? 0 : Math.max(0, now * 1000 - open))
    ensure(Number.isSafeInteger(total) && total >= 0, 'Invalid chest pause time', ErrorCode.GameConfig)
    return Math.floor(total / 1000)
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

// 9974 times is the paid reward quantity. The type-4 chest counter and
// 9609 instead report a single opening, even for a three-share payment.
export function recordChestClaim(run, shares, now) {
    run.chest_claimed = true
    run.claim_times = shares
    run.chest_claimed_at = now
}
