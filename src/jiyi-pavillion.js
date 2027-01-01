import { randomInt as defaultRandom } from 'node:crypto'
import policy from '../configs/jiyi-pavillion-policy.json' with { type: 'json' }
import { activityValid, activityWindow } from './activity-access.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure, syncPlayer } from './handlers/common.js'
import { spend, spendCurrency } from './inventory.js'
import {
    COIN,
    PERIODS,
    SLOT_DISH,
    conditionList,
    jiyiCondition,
    jiyiModel,
    jiyiProgress,
    unlockedSlots,
} from './jiyi-pavillion-tables.js'
import { grantRewards, parseRewards } from './rewards.js'
import { nextWorldDailyBoundary } from './world-daily-collections.js'

export const EXPLORE = 0,
    OPERATE = 1,
    SETTLE = 2
const DAY = 86400,
    PENDING = 1,
    SUCCESS = 2,
    FAILED = 3,
    ATTR = [101, 102],
    RATE = 703,
    ABSENT = 401
const numbers = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)

export const jiyiLedger = (state) => readDraftField(state, 'jiyiPavillion')
const edit = (state) => (state.jiyiPavillion = structuredClone(jiyiLedger(state)))
const roll = (c, n) => (c.randomInt ?? defaultRandom)(n)
const levelRow = (model, ledger) => model.levels.get(ledger.level)
export const roundRow = (model, ledger) => model.rounds.get(Math.min(ledger.round.id, model.rounds.size))

const guideDone = (model, state) =>
    (readDraftField(state, 'taskRecords') ?? []).some((row) => row.task_id === model.guide && row.count > 0)
const opened = (model, tables, state, now) => activityValid(tables, model.activity, state, now)

// Every request names the activity. Returns a private copy of the ledger.
export function requireJiyi(c, activityId) {
    const model = jiyiModel(c.tables)
    ensure(model && jiyiLedger(c.state), 'Pavilion is not open', ErrorCode.JiyiPavillionNotOpen)
    ensure(
        (activityId === undefined || activityId === model.activity.id) && opened(model, c.tables, c.state, c.now),
        'Pavilion is not open',
        ErrorCode.JiyiPavillionNotOpen,
    )
    return { model, ledger: edit(c.state) }
}

// Idle income accrues per minute up to idle_limit, which is one day's worth.
export function settleIdle(model, ledger, now) {
    const row = levelRow(model, ledger),
        idle = ledger.idle
    if (!row.unlock_main_afk) return
    if (!idle.since) idle.since = now
    const minutes = Math.max(0, Math.floor((now - idle.since) / 60))
    idle.accumulated = Math.max(
        idle.accumulated,
        Math.min(row.idle_limit, idle.accumulated + minutes * row.idle_reward),
    )
    idle.since += minutes * 60
}
export const idlePerHour = (model, ledger) => {
    const row = levelRow(model, ledger)
    return row.unlock_main_afk ? row.idle_reward * 60 : 0
}

// LOCAL: the day lock counts from the configured start. Zero leaves it open.
function dayLockOpen(c, model, row) {
    const start = activityWindow(c.tables, model.activity, c.now).start_time
    if (!row.open_time || !start) return true
    const days = (nextWorldDailyBoundary(c.tables, c.now) - nextWorldDailyBoundary(c.tables, start)) / DAY
    return days >= row.open_time
}
const canUpgrade = (c, model, ledger) =>
    model.levels.has(ledger.level + 1) &&
    conditionList(model, c.state, ledger, levelRow(model, ledger).levelup_condition) &&
    dayLockOpen(c, model, levelRow(model, ledger))

export function refreshGuests(model, state, ledger) {
    for (const guest of model.guests.values())
        if (!ledger.guests[guest.id] && jiyiCondition(model, state, ledger, guest.condition))
            ledger.guests[guest.id] = { level: 1, exp: 0 }
}
const openPlaces = (model, state, ledger) =>
    [...model.explores.values()].filter((row) => jiyiCondition(model, state, ledger, row.condition))

export function openRound(c, model, ledger) {
    const { state } = c,
        round = ledger.round,
        explore = ledger.explore,
        config = roundRow(model, ledger)
    ledger.buffs = ledger.buffs.filter((buff) => buff.until === undefined || buff.until >= round.id)
    Object.assign(explore, { used: 0, invite: [], events: [] })
    const roams =
        config.explore_stage > 0 &&
        levelRow(model, ledger).unlock_explore === 1 &&
        openPlaces(model, state, ledger).length > 0
    round.step = roams ? EXPLORE : OPERATE
    if (!roams) return
    refreshGuests(model, state, ledger)
    const absent = new Set(
        ledger.buffs.filter((buff) => buff.attr === ABSENT && buff.from <= round.id).map((buff) => buff.owner_id),
    )
    for (const id of numbers(config.special_guest)) {
        const guest = ledger.guests[id],
            row = guest && model.guestLevels.get(id)?.get(guest.level)
        if (!row || absent.has(id)) continue
        const [dialogue] = numbers(row.invite_dialogue),
            [letter] = numbers(row.invite_letter)
        if (dialogue || letter)
            explore.invite.push({ guest: id, way: dialogue ? 1 : 2, content: dialogue || letter, state: PENDING })
    }
    const unread = model.events.filter(
            (row) => !explore.done.includes(row.id) && jiyiCondition(model, state, ledger, row.condition),
        ),
        [least = 1, most = least] = numbers(levelRow(model, ledger).event_num)
    for (let left = least + roll(c, most - least + 1); left > 0 && unread.length; left--)
        explore.events.push(unread.splice(roll(c, unread.length), 1)[0].id)
}

const cycle = (tables, now) => {
    const next = nextWorldDailyBoundary(tables, now)
    ensure(next !== null, 'Daily refresh hour is unavailable', ErrorCode.GameConfig)
    return next - DAY
}
export const lampHeld = (model, state) =>
    Number(readDraftField(state, 'player').attr_infos.attrs.find((row) => row.attr_id === model.lamp.id)?.attr_val ?? 0)
// Monday first. Days missed offline are granted until the holding limit.
function grantLamps(c, model, ledger) {
    const today = cycle(c.tables, c.now)
    let held = lampHeld(model, c.state),
        added = 0
    for (let day = ledger.fee.day + DAY; day <= today && held < model.lamp.limit; day += DAY) {
        const weekday = (Math.floor((day + 8 * 3600) / DAY) + 3) % 7,
            amount = Math.min(model.lamp.grants[weekday], model.lamp.limit - held)
        held += amount
        added += amount
    }
    ledger.fee = { day: today, total: ledger.fee.total + added }
    if (added) grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: model.lamp.id, itemnum: added }])
    return added
}

// Read-only. The timer asks this on every tick, so a running pavilion only
// compares times. Requests and the refresh itself check the full admission.
export function jiyiDue(tables, state, now) {
    const model = jiyiModel(tables)
    if (!model || state.sharedTeamRun) return false
    const ledger = jiyiLedger(state)
    if (!ledger) return guideDone(model, state) && opened(model, tables, state, now)
    const { start_time, end_time } = activityWindow(tables, model.activity, now),
        within = now >= start_time && now <= end_time
    if (ledger.closed) return within && opened(model, tables, state, now)
    return !within || ledger.fee.day < cycle(tables, now)
}
export function refreshJiyi(c) {
    const { tables, state, now } = c
    if (!jiyiDue(tables, state, now)) return false
    const model = jiyiModel(tables)
    if (!jiyiLedger(state)) {
        const ledger = (state.jiyiPavillion = {
            version: 1,
            level: 1,
            dishes: {},
            staffs: {},
            guests: {},
            slots: {},
            stories: [],
            explore: { entries: {}, used: 0, invite: [], events: [], done: [], invites: 0 },
            round: { id: 1, step: OPERATE },
            idle: { accumulated: 0, since: 0, claimed: 0 },
            operate: { sales: 0, count: 0, recent: [] },
            buffs: [],
            track: 0,
            fee: { day: cycle(tables, now), total: 0 },
        })
        for (const [type, slots] of model.slots) {
            ledger.slots[type] = {}
            for (const { id, initial } of slots) {
                if (!initial) continue
                ledger.slots[type][id] = initial
                ledger[type === SLOT_DISH ? 'dishes' : 'staffs'][initial] = 1
            }
        }
        refreshGuests(model, state, ledger)
        openRound(c, model, ledger)
        grantRewards(tables, state, model.initialItems)
        syncPlayer(c)
    } else {
        const ledger = edit(state),
            open = opened(model, tables, state, now)
        if (open) delete ledger.closed
        else ledger.closed = true
        if (open && grantLamps(c, model, ledger))
            c.push('CSProtoSyncPlayerData', { attr_infos: state.player.attr_infos })
    }
    publishJiyi(c)
    return true
}

function rewardRate(ledger) {
    return ledger.buffs
        .filter((buff) => buff.attr === RATE && buff.from <= ledger.round.id)
        .reduce((sum, buff) => sum + buff.value, 1000)
}
const scaled = (ledger, text) =>
    parseRewards(text)
        .map((item) => ({ ...item, itemnum: Math.floor((item.itemnum * Math.max(0, rewardRate(ledger))) / 1000) }))
        .filter((item) => item.itemnum > 0)
const exploreRow = (model, ledger, id) => model.exploreLevels.get(id)?.get(ledger.explore.entries[id]?.level ?? 1)
function merge(lists) {
    const result = new Map()
    for (const item of lists.flat()) {
        const key = `${item.itemtype}:${item.itemid}`,
            old = result.get(key)
        if (old) old.itemnum += item.itemnum
        else result.set(key, { ...item })
    }
    return [...result.values()]
}
function harvestOf(model, ledger, id) {
    const { entries, used } = ledger.explore
    if (!entries[id]?.passed || used || ledger.round.step !== EXPLORE || !levelRow(model, ledger).unlock_sweep)
        return []
    return scaled(ledger, exploreRow(model, ledger, id)?.afk_reward_limit)
}

// Only these buffs are armed again by the client when an operation starts.
const wireBuffs = (ledger) =>
    ledger.buffs
        .filter((buff) => buff.attr === 101 || (buff.attr === 701 && buff.left > 0))
        .map(({ owner_type, owner_id, buff_id, stack, left }) => ({
            owner_type,
            owner_id,
            buff_id,
            stack,
            left_count: left ?? 0,
        }))
export function jiyiSnapshot(tables, state, now) {
    const model = jiyiModel(tables),
        saved = model && jiyiLedger(state)
    if (!saved) return undefined
    if (saved.closed || !opened(model, tables, state, now)) return { data: [] }
    const ledger = structuredClone(saved),
        { explore, operate } = ledger
    settleIdle(model, ledger, now)
    const entries = (rows, map) => Object.entries(rows).map(([id, value]) => map(Number(id), value))
    return {
        data: [
            {
                activity_id: model.activity.id,
                tower_aty_base: {
                    building: {
                        build_id: model.building,
                        level: ledger.level,
                        progress_val: [
                            { condition_id: 16007, condition_val: operate.sales },
                            { condition_id: 16011, condition_val: operate.count },
                        ],
                        can_update: canUpgrade({ tables, state, now }, model, ledger),
                    },
                    dishes: { dishes: entries(ledger.dishes, (dish_id, level) => ({ dish_id, level })) },
                    slots: {
                        slots: [...model.slots].map(([slot_type, slots]) => ({
                            slot_type,
                            entries: slots.map(({ id, condition }) => ({
                                id,
                                item_id: ledger.slots[slot_type]?.[id] ?? 0,
                                unlocked: jiyiCondition(model, state, ledger, condition),
                            })),
                        })),
                    },
                    staffs: {
                        staffs: entries(ledger.staffs, (staff_id, level) => ({ staff_id, level, is_recruited: true })),
                    },
                    guests: { guests: entries(ledger.guests, (guest_id, guest) => ({ guest_id, ...guest })) },
                    is_reward: true,
                    story: { story_record: ledger.stories },
                    explore: {
                        entries: openPlaces(model, state, ledger).map(({ id }) => ({
                            explore_id: id,
                            level: explore.entries[id]?.level ?? 1,
                            is_passed: !!explore.entries[id]?.passed,
                            last_afk_settle_ts: '0',
                            afk_storage: harvestOf(model, ledger, id),
                        })),
                        used_period_count: explore.used,
                        invite: {
                            entries: explore.invite.map((row) => ({
                                special_guest_id: row.guest,
                                invite_way: row.way,
                                content_id: row.content,
                                invite_state: row.state,
                            })),
                        },
                        explore_events: { round_event_ids: explore.events, done_event_ids: explore.done },
                        condition_stat: {
                            mop_up_stat: {
                                entries: entries(explore.entries, (explore_id, row) => ({
                                    explore_id,
                                    total_count: row.trips,
                                })),
                            },
                            invite_stat: { total_count: explore.invites },
                        },
                    },
                    round: { round_id: ledger.round.id, round_step: ledger.round.step },
                    idle: {
                        accumulated: String(ledger.idle.accumulated),
                        last_settle_ts: String(ledger.idle.since),
                        claimsum: String(ledger.idle.claimed),
                    },
                    operate: {
                        history_sales: String(operate.sales),
                        recent_sales: operate.recent,
                        operate_count: operate.count,
                    },
                    buffs: { buff_datas: wireBuffs(ledger) },
                    track_dish_id: ledger.track,
                    fee_gain_total: ledger.fee.total,
                    fee_last_grant_ts: ledger.fee.day,
                },
            },
        ],
    }
}
// The client confirms a pending command from this sync, before or after its reply.
export function publishJiyi(c) {
    const value = jiyiSnapshot(c.tables, c.state, c.now)
    if (!value) return
    ;(c.pushBefore ?? c.push)('SCProtoJiyiPavillionSync', value)
    const model = jiyiModel(c.tables)
    if (c.pushBefore && value.data.length) c.activityCatalog?.notifyOne(c, model.activity)
}

function pay(c, text, free = false) {
    const costs = parseRewards(text)
    ensure(free || costs.length, 'Pavilion cost is missing', ErrorCode.JiyiPavillionConfig)
    for (const { itemtype, itemid, itemnum } of costs)
        if (itemtype === 10) spendCurrency(c.state, itemid, itemnum)
        else {
            ensure(itemtype === 3, 'Unsupported pavilion cost', ErrorCode.JiyiPavillionConfig)
            spend(c.state, new Map([[itemid, itemnum]]), 0, c.now)
        }
}
function upgradeBuilding(c, model, ledger, id) {
    ensure(id === model.building, 'Unknown building', ErrorCode.JiyiPavillionAtyDate)
    ensure(model.levels.has(ledger.level + 1), 'Building is at its maximum', ErrorCode.JiyiPavillionBuildLevelMax)
    ensure(canUpgrade(c, model, ledger), 'Building cannot be upgraded', ErrorCode.JiyiPavillionBuildLevelConfig)
    settleIdle(model, ledger, c.now)
    ledger.level++
    settleIdle(model, ledger, c.now)
    refreshGuests(model, c.state, ledger)
}
function upgradeDish(c, model, ledger, id) {
    const level = ledger.dishes[id],
        row = level && model.dishLevels.get(id)?.get(level)
    ensure(row, 'Dish is not developed', ErrorCode.JiyiPavillionDishActivateConfig)
    ensure(model.dishLevels.get(id).has(level + 1), 'Dish is at its maximum', ErrorCode.JiyiPavillionDishLevelMax)
    ensure(
        jiyiCondition(model, c.state, ledger, row.upgrade_condition),
        'Dish upgrade is locked',
        ErrorCode.JiyiPavillionDishLevelConfig,
    )
    pay(c, row.upgrade_item)
    ledger.dishes[id] = level + 1
}
function upgradeStaff(c, model, ledger, id) {
    const level = ledger.staffs[id],
        row = level && model.staffLevels.get(id)?.get(level)
    ensure(row, 'Staff is not recruited', ErrorCode.JiyiPavillionStaffActivateConfig)
    ensure(model.staffLevels.get(id).has(level + 1), 'Staff is at its maximum', ErrorCode.JiyiPavillionStaffLevelMax)
    pay(c, row.upgrade_item)
    ledger.staffs[id] = level + 1
}
export function upgradeJiyiEntity(c, { activity_id, entity_type, entity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id),
        upgrade = { 1: upgradeBuilding, 2: upgradeDish, 3: upgradeStaff }[entity_type]
    ensure(upgrade, 'Unsupported pavilion upgrade')
    upgrade(c, model, ledger, entity_id)
    publishJiyi(c)
    return {}
}
export function activateJiyiEntity(c, { activity_id, entity_type, entity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    ensure([2, 3].includes(entity_type), 'Unsupported pavilion activation')
    const dish = entity_type === 2,
        row = (dish ? model.dishes : model.staffs).get(entity_id),
        owned = dish ? ledger.dishes : ledger.staffs
    ensure(
        row && !owned[entity_id] && jiyiCondition(model, c.state, ledger, row.unlock_condition),
        'Pavilion entity cannot be activated',
        dish ? ErrorCode.JiyiPavillionDishActivateConfig : ErrorCode.JiyiPavillionStaffActivateConfig,
    )
    pay(c, dish ? row.rd_item : row.consume, true)
    owned[entity_id] = 1
    publishJiyi(c)
    return {}
}
export function updateJiyiSlot(c, { activity_id, change_type, slot_type, slot_id, entity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id),
        slots = model.slots.get(slot_type)
    ensure(slots, 'Unknown slot type', ErrorCode.JiyiPavillionSlotType)
    ensure(
        slots.some((slot) => slot.id === slot_id),
        'Unknown slot',
        ErrorCode.JiyiPavillionSlotDate,
    )
    const entries = (ledger.slots[slot_type] ??= {})
    if (change_type === 2) {
        ensure(entries[slot_id], 'Slot is empty', ErrorCode.JiyiPavillionSlotDate)
        // Only the menu and the chefs must keep one member.
        ensure(
            ![1, SLOT_DISH].includes(slot_type) || Object.keys(entries).length > 1,
            'The last member must stay',
            ErrorCode.JiyiPavillionSlotLast,
        )
        delete entries[slot_id]
    } else {
        ensure(change_type === 1, 'Unknown slot change')
        ensure(
            unlockedSlots(model, c.state, ledger, slot_type).some((slot) => slot.id === slot_id),
            'Slot is locked',
            ErrorCode.JiyiPavillionSlotLock,
        )
        const dish = slot_type === SLOT_DISH
        ensure(
            dish
                ? ledger.dishes[entity_id]
                : ledger.staffs[entity_id] && model.staffs.get(entity_id)?.position === slot_type,
            'Entity does not fit this slot',
            dish ? ErrorCode.JiyiPavillionDishActivateConfig : ErrorCode.JiyiPavillionSlotType,
        )
        // Moving onto an occupied slot exchanges both members.
        const from = Object.keys(entries).find((id) => entries[id] === entity_id),
            replaced = entries[slot_id]
        if (from !== undefined && Number(from) !== slot_id) {
            if (replaced) entries[from] = replaced
            else delete entries[from]
        }
        entries[slot_id] = entity_id
    }
    publishJiyi(c)
    return {}
}
export function recordJiyiStory(c, { activity_id, story_id }) {
    const { model, ledger } = requireJiyi(c, activity_id),
        row = model.stories.get(story_id)
    ensure(row, 'Unknown pavilion story', ErrorCode.JiyiPavillionConfig)
    // The client has already marked it as played, so no sync is needed.
    if (!ledger.stories.includes(story_id)) ledger.stories.push(story_id)
    return {}
}
export function trackJiyiDish(c, { activity_id, dish_id = 0 }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    ensure(!dish_id || model.dishes.has(dish_id), 'Unknown dish', ErrorCode.JiyiPavillionConfig)
    ledger.track = dish_id
    publishJiyi(c)
    return {}
}
export function jiyiIdleInfo(c, { activity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    settleIdle(model, ledger, c.now)
    return {
        activity_id,
        accumulated: String(ledger.idle.accumulated),
        rate_per_hour: String(idlePerHour(model, ledger)),
    }
}
export function claimJiyiIdle(c, { activity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    settleIdle(model, ledger, c.now)
    const amount = ledger.idle.accumulated
    ensure(amount > 0, 'No idle income', ErrorCode.JiyiPavillionIdleEmpty)
    ledger.idle.accumulated = 0
    ledger.idle.claimed += amount
    const rewards = grantRewards(c.tables, c.state, [{ itemtype: 10, itemid: COIN, itemnum: amount }])
    publishJiyi(c)
    return { activity_id, got_rewards: { rewards } }
}
export function finishJiyiSettlement(c, { activity_id }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    ensure(ledger.round.step === SETTLE, 'Round is not settling', ErrorCode.JiyiPavillionSettleStepNotMatch)
    ledger.round.id++
    openRound(c, model, ledger)
    publishJiyi(c)
    return {}
}

// Exploration. Each successful action uses one period, the one-key ones both.
function requireExplore(c, activityId, code = ErrorCode.JiyiPavillionExploreNotYunYou) {
    const context = requireJiyi(c, activityId)
    ensure(context.ledger.round.step === EXPLORE, 'Round is not exploring', code)
    ensure(
        context.ledger.explore.used < PERIODS,
        'No exploration period is left',
        ErrorCode.JiyiPavillionExplorePeriodNotEnough,
    )
    return context
}
function requirePlace(c, model, ledger, id, passed) {
    const row = model.explores.get(id),
        entry = ledger.explore.entries[id]
    ensure(
        row && levelRow(model, ledger).unlock_explore === 1 && jiyiCondition(model, c.state, ledger, row.condition),
        'Exploration place is locked',
        ErrorCode.JiyiPavillionExploreStageConditionInvalid,
    )
    ensure(
        !!entry?.passed === passed,
        passed ? 'Exploration place is not passed' : 'Exploration place is already passed',
        passed ? ErrorCode.JiyiPavillionExploreStageNotPassed : ErrorCode.JiyiPavillionExploreStagePassed,
    )
    return row
}
function usePeriods(ledger, count) {
    ledger.explore.used = Math.min(PERIODS, ledger.explore.used + count)
    if (ledger.explore.used === PERIODS) ledger.round.step = OPERATE
}
export function requireJiyiChallenge(c, { activity_id, explore_id }) {
    const { model, ledger } = requireExplore(c, activity_id)
    requirePlace(c, model, ledger, explore_id, false)
    return explore_id
}
// Runs once per attempt. A result without the opened round grants nothing.
export function settleJiyiExplore(c, run) {
    if (run.kind !== 'jiyi' || run.jiyi_settled || ![3, 4].includes(run.status)) return
    run.jiyi_settled = true
    const model = jiyiModel(c.tables),
        id = run.entrust_id,
        passed = run.status === 3 && !!run.battle_complete
    let rewards = []
    if (passed && model && jiyiLedger(c.state)) {
        const ledger = edit(c.state),
            entry = ledger.explore.entries[id]
        if (!entry?.passed && ledger.round.step === EXPLORE && ledger.explore.used < PERIODS) {
            rewards = grantRewards(c.tables, c.state, scaled(ledger, model.explores.get(id).pass_reward))
            ledger.explore.entries[id] = { level: 1, passed: true, trips: 1 }
            usePeriods(ledger, 1)
            syncPlayer({ ...c, push: c.pushBefore })
            publishJiyi(c)
        }
    }
    // The client opens its own settlement page only for a passed result.
    c.pushBefore('SCProtoJiyiPavillionExploreChallengeResultNtf', {
        activity_id: model?.activity.id ?? 0,
        explore_id: id,
        is_passed: passed,
        challenge_rewards: { rewards },
    })
}
export function sweepJiyiExplore(c, { activity_id, explore_id }) {
    const { model, ledger } = requireExplore(c, activity_id)
    requirePlace(c, model, ledger, explore_id, true)
    const rewards = grantRewards(c.tables, c.state, scaled(ledger, exploreRow(model, ledger, explore_id)?.sweep_reward))
    ensure(rewards.length, 'Exploration place has no goods', ErrorCode.JiyiPavillionExploreSweepRewardEmpty)
    ledger.explore.entries[explore_id].trips++
    usePeriods(ledger, 1)
    publishJiyi(c)
    return { activity_id, explore_id, sweep_rewards: { rewards } }
}
export function harvestJiyiExplore(c, { activity_id }) {
    const { model, ledger } = requireExplore(c, activity_id)
    ensure(
        levelRow(model, ledger).unlock_sweep === 1,
        'One-key harvest is locked',
        ErrorCode.JiyiPavillionExploreAfkNotUnlocked,
    )
    ensure(!ledger.explore.used, 'Both periods are required', ErrorCode.JiyiPavillionExplorePeriodNotEnough)
    const places = Object.keys(ledger.explore.entries).map(Number),
        items = merge(places.map((id) => harvestOf(model, ledger, id)))
    ensure(items.length, 'No goods to harvest', ErrorCode.JiyiPavillionExploreAfkEmpty)
    const rewards = grantRewards(c.tables, c.state, items)
    usePeriods(ledger, PERIODS)
    publishJiyi(c)
    return { activity_id, got_rewards: { rewards } }
}
export function jiyiHarvestInfo(c, { activity_id }) {
    requireJiyi(c, activity_id)
    publishJiyi(c)
    return {}
}
export function upgradeJiyiExplore(c, { activity_id, explore_id }) {
    const { model, ledger } = requireJiyi(c, activity_id)
    requirePlace(c, model, ledger, explore_id, true)
    const entry = ledger.explore.entries[explore_id],
        row = exploreRow(model, ledger, explore_id)
    ensure(
        model.exploreLevels.get(explore_id).has(entry.level + 1),
        'Exploration place is at its maximum',
        ErrorCode.JiyiPavillionExploreStageLevelMax,
    )
    ensure(
        jiyiCondition(model, c.state, ledger, row.condition),
        'Exploration upgrade is locked',
        ErrorCode.JiyiPavillionExploreStageConditionInvalid,
    )
    pay(c, row.consume)
    entry.level++
    publishJiyi(c)
    return { activity_id, explore_id, level: entry.level }
}
export function inviteJiyiGuest(c, { activity_id, special_guest_id, is_correct }) {
    const { ledger } = requireExplore(c, activity_id, ErrorCode.JiyiPavillionExploreInviteNotYunYou),
        entry = ledger.explore.invite.find((row) => row.guest === special_guest_id)
    ensure(entry, 'Guest is not in this round', ErrorCode.JiyiPavillionGuestNotInRound)
    ensure(entry.state === PENDING, 'Guest was already invited', ErrorCode.JiyiPavillionExploreInviteGuestInvalid)
    entry.state = is_correct ? SUCCESS : FAILED
    if (is_correct) {
        ledger.explore.invites++
        usePeriods(ledger, 1)
    }
    publishJiyi(c)
    return { activity_id, special_guest_id, invite_state: entry.state, used_period_count: ledger.explore.used }
}
export function inviteAllJiyiGuests(c, { activity_id }) {
    const { model, ledger } = requireExplore(c, activity_id, ErrorCode.JiyiPavillionExploreInviteNotYunYou),
        pending = ledger.explore.invite.filter((row) => row.state === PENDING)
    ensure(
        levelRow(model, ledger).unlock_invite === 1,
        'One-key invitation is locked',
        ErrorCode.JiyiPavillionExploreInviteAllLocked,
    )
    ensure(!ledger.explore.used, 'Both periods are required', ErrorCode.JiyiPavillionExploreInviteAllNotMorning)
    ensure(pending.length, 'No guest can be invited', ErrorCode.JiyiPavillionExploreInviteNoData)
    for (const row of pending) row.state = SUCCESS
    ledger.explore.invites += pending.length
    usePeriods(ledger, PERIODS)
    publishJiyi(c)
    return {
        activity_id,
        success_guest_ids: pending.map((row) => row.guest),
        used_period_count: ledger.explore.used,
    }
}
export function finishJiyiEvent(c, { activity_id, event_id }) {
    const { ledger } = requireJiyi(c, activity_id),
        { events, done } = ledger.explore
    ensure(events.includes(event_id), 'Event is not available', ErrorCode.JiyiPavillionExploreEventInvalid)
    events.splice(events.indexOf(event_id), 1)
    done.push(event_id)
    publishJiyi(c)
    return { activity_id, event_id }
}

// 16001..16012 and 81408..81411 in this activity's reward table.
const targets = { 16001: 3, 16003: 3, 16007: 2, 16009: 3, 16011: 2, 16012: 3, 81408: 3, 81410: 3, 81411: 3 }
export const jiyiRewardKinds = [...Object.keys(targets).map(Number), 81409]
export function jiyiRewardRule(tables, tokens, activityId) {
    return (
        (tokens.length === targets[tokens[0]] || (tokens[0] === 81409 && [3, 4].includes(tokens.length))) &&
        tables.find('game_events', activityId)?.type === 160 &&
        jiyiModel(tables)?.activity.id === activityId
    )
}
export const jiyiRewardTarget = (tokens) => (tokens[0] > 81400 ? tokens[1] : tokens.at(-1))
export function jiyiRewardValue(tables, state, tokens) {
    const ledger = jiyiLedger(state)
    return ledger ? jiyiProgress(jiyiModel(tables), state, ledger, tokens)[0] : 0
}

export const jiyiOperations = (state) => jiyiLedger(state)?.operate.count ?? 0

// Lifetime achievements.
const lifetime = { 16001: 3, 16007: 2, 81401: 4, 81402: 4, 81403: 4, 81404: 4, 81405: 3, 81406: 3, 81407: 4 }
export const jiyiAchievementKinds = Object.keys(lifetime).map(Number)
export function jiyiAchievementRule(tables, tokens) {
    const model = jiyiModel(tables)
    if (!model || tokens.length !== lifetime[tokens[0]]) return false
    return tokens[0] === 16007 || tokens[1] === (tokens[0] === 16001 ? model.building : model.activity.id)
}
export function jiyiAchievementValue(tables, state, tokens) {
    const ledger = jiyiLedger(state),
        [kind, , level] = tokens
    if (!ledger) return 0
    const { dishes, staffs, explore, operate } = ledger,
        reached = (levels) => levels.filter((value) => value >= level).length
    switch (kind) {
        case 81401:
            return reached(Object.values(staffs))
        case 81402:
            return reached(Object.values(dishes))
        case 81403:
            return reached(Object.values(explore.entries).map((entry) => (entry.passed ? entry.level : 0)))
        // LOCAL: the parameter is the level on screen, one below the stored level
        // that 16009 and 81410 compare. The task's wanted total is the guests with
        // a full ladder. Guest 1000 stops at its first step and never counts.
        case 81404: {
            const { guestLevels } = jiyiModel(tables),
                full = Math.max(...[...guestLevels.values()].map((levels) => levels.size))
            return reached(
                Object.entries(ledger.guests)
                    .filter(([id]) => guestLevels.get(Number(id))?.size === full)
                    .map(([, guest]) => guest.level - 1),
            )
        }
        case 81405:
            return Object.keys(dishes).length
        case 81406:
            return operate.best ?? 0
        // One round is one day. Only evenings from the given day count.
        case 81407:
            return reached(operate.chefRounds ?? [])
        default:
            return jiyiProgress(jiyiModel(tables), state, ledger, tokens)[0]
    }
}

export function invitedGuests(ledger) {
    return new Set(ledger.explore.invite.filter((row) => row.state === SUCCESS).map((row) => row.guest))
}
// A server skill's lasting buff. Attribute buffs carry a signed rate.
export function keepJiyiBuff(model, ledger, owner_type, owner_id, buffId) {
    const row = model.buffs.get(buffId)
    if (!row?.out_game) return
    const attr = ATTR.includes(row.type) ? row.value : row.type
    if (![101, 701, RATE, ABSENT].includes(attr)) return
    const round = ledger.round.id,
        old = ledger.buffs.find((buff) => buff.owner_id === owner_id && buff.attr === attr && buff.sign === row.type),
        stack = Math.min(row.maxLevel || 1, (old?.stack ?? 0) + 1),
        buff = {
            owner_type,
            owner_id,
            buff_id: buffId,
            attr,
            sign: row.type,
            stack,
            value: (row.type === 102 ? -1 : 1) * row.value2 * stack,
        }
    if (attr === 701) buff.left = row.count
    if (attr === RATE) Object.assign(buff, { from: round + 1, until: round + 1 })
    if (attr === ABSENT) Object.assign(buff, { from: round + 1, until: round + row.count })
    ledger.buffs = [...ledger.buffs.filter((entry) => entry !== old), buff]
}
export const recentSales = policy.recentSales
