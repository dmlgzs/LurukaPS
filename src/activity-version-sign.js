import { createHash } from 'node:crypto'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { queueGrantedHeroes } from './hero-change-sources.js'
import { sameFinishConditionLeaf } from './finish-condition-engine.js'
import loginPolicy from '../configs/login-day-progress-policy.json' with { type: 'json' }

const uint = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
const models = new WeakMap()
function model(tables, row) {
    let cache = models.get(tables)
    if (!cache) models.set(tables, (cache = new Map()))
    const suffix = row.type === 3 ? '' : '_2d'
    const key = row.systemId + suffix
    if (cache.has(key)) return cache.get(key)
    ensure(
        tables.find('game_events_day_attendance_group' + suffix, row.systemId),
        'Attendance display configuration unavailable',
        ErrorCode.ActivityExConfNone,
    )
    const days = tables
        .get('game_events_day_attendance' + suffix)
        .filter((day) => day.eventId === row.systemId)
        .toSorted((a, b) => a.date - b.date)
    ensure(days.length > 0, 'Attendance rewards unavailable', ErrorCode.ActivityRewardConfNone)
    const ids = new Set()
    const rewards = days.map((day, index) => {
        ensure(
            uint(day.id) && day.id > 0 && !ids.has(day.id) && day.date === index + 1,
            'Invalid attendance reward sequence',
            ErrorCode.GameConfig,
        )
        ids.add(day.id)
        const items = parseRewards(day.reward)
        ensure(
            items.length > 0 &&
                items.every((item) =>
                    [item.itemtype, item.itemid, item.itemnum].every((value) => uint(value) && value > 0),
                ),
            'Invalid attendance reward definition',
            ErrorCode.GameConfig,
        )
        return items
    })
    cache.set(key, rewards)
    return rewards
}

// Old receipts describe consecutive claims. Only sparse claims need the
// exact day mask as well. Keep a single source of truth in the receipt log.
const prefix = (count) => 2 ** count - 1
function dayCount(bits) {
    let count = 0
    for (; bits; bits = (bits & (bits - 1)) >>> 0) count++
    return count
}

export function capturedAttendance(sign, daily) {
    const bits = sign.reward_bit ?? 0
    const data = {
        count: sign.count ?? 0,
        time: sign.time ?? 0,
        reward_count: bits ? dayCount(bits) : (sign.reward_count ?? 0),
    }
    if (daily && !bits) return data
    const claims = data.reward_count
        ? [{ from: 1, to: data.reward_count, time: data.time, key: null, ...(bits && { bits }) }]
        : []
    return daily ? { ...data, claimedBeforeTracking: 0, claims } : { version: 1, ...data, claims }
}

function ledger(entry, maximum, daily) {
    const data = daily
        ? entry.sign
        : (entry.versionSign ??= { version: 1, count: 0, time: 0, reward_count: 0, claims: [] })
    ensure(
        data &&
            typeof data === 'object' &&
            !Array.isArray(data) &&
            (daily || data.version === 1) &&
            [data.count, data.time, data.reward_count].every(uint) &&
            data.count <= maximum &&
            data.count <= 32 &&
            data.reward_count <= data.count &&
            (data.count === 0 ? data.time === 0 : data.time > 0),
        'Invalid attendance progress',
        ErrorCode.GameConfig,
    )
    // Pre-receipt 10403 saves only tracked the number of claimed days.
    // Preserve this prefix without inventing historical requests.
    if (daily && data.claims === undefined && data.claimedBeforeTracking === undefined)
        return { data, bits: prefix(data.reward_count) }
    let previous = daily ? data.claimedBeforeTracking : 0
    ensure(
        uint(previous) && previous <= data.reward_count && Array.isArray(data.claims) && data.claims.length <= maximum,
        'Invalid attendance receipts',
        ErrorCode.GameConfig,
    )
    let bits = prefix(previous)
    const keys = new Set()
    for (const claim of data.claims) {
        ensure(
            claim &&
                typeof claim === 'object' &&
                uint(claim.from) &&
                uint(claim.to) &&
                uint(claim.time) &&
                claim.from === previous + 1 &&
                claim.to >= claim.from &&
                claim.to <= data.reward_count &&
                (claim.key === null ||
                    (typeof claim.key === 'string' && /^[a-f0-9]{64}$/.test(claim.key) && !keys.has(claim.key))),
            'Invalid attendance claim receipt',
            ErrorCode.GameConfig,
        )
        const added = claim.bits === undefined ? prefix(claim.to) - prefix(previous) : claim.bits
        ensure(
            uint(added) && added <= prefix(data.count) && !(bits & added) && dayCount(added) === claim.to - previous,
            'Invalid attendance day mask',
            ErrorCode.GameConfig,
        )
        bits = (bits | added) >>> 0
        previous = claim.to
        if (claim.key !== null) keys.add(claim.key)
    }
    ensure(previous === data.reward_count, 'Attendance rewards have no claim receipt', ErrorCode.GameConfig)
    return { data, bits }
}

export function attendanceSnapshot(tables, entry, row, now, day) {
    ensure(uint(now) && now > 0 && typeof day === 'function', 'Invalid attendance clock', ErrorCode.GameConfig)
    const rewards = model(tables, row),
        { data, bits } = ledger(entry, rewards.length, row.type === 3)
    // Conservative existing attendance policy: observe one actual active day,
    // not all intervening offline days. Official missed-login/backfill rules
    // are not recovered. Clock rollback never creates another observed day.
    if (data.count < rewards.length && (!data.time || day(now) > day(data.time))) {
        data.count++
        data.time = now
        if (row.type === 3) data.hidden = false
    }
    return { count: data.count, time: data.time, reward_count: data.reward_count, ...(bits && { reward_bit: bits }) }
}

// 10400 deletes the client card. Delay that until the next login so that
// the final 10403 callback can still read the active sign page and its cells.
export function closeCompletedAttendance(tables, entry, row, freshEntry) {
    if (
        row.type !== 3 ||
        loginPolicy.dailySignClose?.afterAllRewards !== 'next-main-entry-except-reconnect' ||
        !sameFinishConditionLeaf(row.eventClosed, [15102, row.id]) ||
        entry.sign.reward_count !== model(tables, row).length
    )
        return false
    if (freshEntry && !entry.sign.hidden) entry.sign.hidden = true
    return entry.sign.hidden === true
}

export function claimAttendance(c, catalog, id, type, requested = 0) {
    const config = catalog.rows.find((row) => row.id === id)
    ensure(config, 'Unknown attendance activity', ErrorCode.ActivityNotFond)
    ensure(config.type === type, 'Wrong attendance activity type', ErrorCode.ActivityTypeNotEqual)
    const { row, entry } = catalog.require(c.state, c.now, id, [type]),
        rewards = model(catalog.tables, row),
        daily = type === 3,
        { data, bits } = ledger(entry, rewards.length, daily)
    ensure(
        uint(requested) && (!requested || dayCount(requested) === 1),
        'Invalid attendance day selection',
        ErrorCode.ActivityRewardParamError,
    )
    const earned = prefix(data.count)
    ensure(requested <= earned, 'Attendance day not earned', ErrorCode.ActivityRewardStateError)
    const selected = ((requested || earned) & ~bits) >>> 0
    let key = null
    if (c.requestKey !== null && c.requestKey !== undefined) {
        ensure(
            typeof c.requestKey === 'string' && c.requestKey.length > 0 && c.requestKey.length <= 512,
            'Invalid attendance request identity',
            ErrorCode.GameConfig,
        )
        key = createHash('sha256').update(c.requestKey).digest('hex')
    }
    if ((key && data.claims?.some((claim) => claim.key === key)) || !selected) {
        catalog.notifyOne(c, row)
        return { rewards: [] }
    }
    const from = data.reward_count + 1,
        to = data.reward_count + dayCount(selected),
        granted = grantRewards(c.tables, c.state, rewards.filter((_, index) => selected & (1 << index)).flat())
    if (daily && !data.claims) {
        data.claimedBeforeTracking = data.reward_count
        data.claims = []
    }
    data.reward_count = to
    data.claims.push({
        from,
        to,
        time: c.now,
        key,
        ...(selected !== prefix(to) - prefix(from - 1) && { bits: selected }),
    })
    // Game publishes the changed inventory, vehicles and heroes before
    // the Rewards callback. Don't send a second full roster and bag.
    queueGrantedHeroes(c, granted)
    catalog.notifyOne(c, row)
    const source = rewardSource(c.tables, daily ? 'activityDailySign' : 'activityVersionSign')
    return { rewards: granted, ...(source === undefined ? {} : { src: source }) }
}
