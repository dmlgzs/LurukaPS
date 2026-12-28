import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'
import { sameFinishConditionLeaf } from './finish-condition-engine.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
const byTable = new WeakMap()

function coursesFor(tables, event) {
    let cache = byTable.get(tables)
    if (!cache) byTable.set(tables, (cache = new Map()))
    if (cache.has(event.id)) return cache.get(event.id)
    const config = tables.find('game_events_hero_trial', event.systemId)
    ensure(config, 'Activity teaching configuration is unavailable', ErrorCode.ActivityExConfNone)
    const ids = String(config.listId ?? '')
        .split('|')
        .map(Number)
    const rewards = String(config.reward ?? '')
        .split('|')
        .map(Number)
    ensure(
        ids.length > 0 &&
            ids.every(positive) &&
            new Set(ids).size === ids.length &&
            rewards.length === ids.length &&
            rewards.every(positive) &&
            new Set(rewards).size === rewards.length,
        'Activity teaching course list is malformed',
        ErrorCode.GameConfig,
    )
    // The client uses the same tab index for listId and reward.
    const courses = new Map()
    for (const [index, id] of ids.entries()) {
        const member = tables.find('game_events_hero_trial_list', id)
        const train = tables.get('train_task').find((row) => row.taskid === member?.trainTaskId)
        ensure(member && train, 'Activity teaching course configuration is unavailable', ErrorCode.TrainTaskConfNone)
        ensure(
            train.groupType === 2 && train.heroId === id,
            'Activity teaching hero binding is malformed',
            ErrorCode.GameConfig,
        )
        const reward = tables.find('game_events_reward', rewards[index])
        ensure(reward, 'Activity teaching reward is unavailable', ErrorCode.ActivityRewardConfNone)
        ensure(
            reward.groupId === event.id &&
                sameFinishConditionLeaf(reward.finishCondition, [61014, event.id, train.taskid]),
            'Activity teaching course and reward disagree',
            ErrorCode.GameConfig,
        )
        courses.set(train.taskid, reward.id)
    }
    cache.set(event.id, courses)
    return courses
}

export function activityTeachingCourse(tables, activityId, teachingId) {
    const event = tables.find('game_events', activityId)
    return event?.type === 110 && positive(teachingId) && coursesFor(tables, event).has(teachingId)
}

function records(state, activityId) {
    const ledger = readDraftField(state, 'activityTeachingRecords')
    ensure(
        ledger === undefined || (ledger && typeof ledger === 'object' && !Array.isArray(ledger)),
        'Activity teaching completion ledger is malformed',
        ErrorCode.GameConfig,
    )
    const rows = ledger?.[activityId] ?? []
    ensure(
        Array.isArray(rows) && rows.every(positive) && new Set(rows).size === rows.length,
        'Activity teaching completion records are malformed',
        ErrorCode.GameConfig,
    )
    return rows
}

export function activityTeachingComplete(tables, state, activityId, teachingId, contextActivityId) {
    return teachingRewardSource(tables, state, activityId, teachingId, contextActivityId) === 'activity'
}

// A regular introductory course can qualify for the matching trial reward
// without recording a clear in the event's own completion ledger.
export function teachingRewardSource(tables, state, activityId, teachingId, contextActivityId) {
    if (activityId !== contextActivityId || !activityTeachingCourse(tables, activityId, teachingId)) return null
    if (records(state, activityId).includes(teachingId)) return 'activity'
    const completed = readDraftField(state, 'teachingRecords')
    return Array.isArray(completed) && completed.includes(teachingId) ? 'course' : null
}

export function creditActivityTeaching(tables, state, run) {
    const activityId = run?.teaching_activity ?? 0
    if (!activityId) return false
    ensure(
        activityTeachingCourse(tables, activityId, run.teaching_id),
        'Teaching course does not belong to the activity',
        ErrorCode.InvalidArgument,
    )
    const completed = records(state, activityId)
    if (completed.includes(run.teaching_id)) return false
    // Only the verified final dungeon completion calls this producer. Ordinary
    // course records and old unscoped values never backfill a different event.
    state.activityTeachingRecords = {
        ...state.activityTeachingRecords,
        [activityId]: [...completed, run.teaching_id],
    }
    return true
}

export function notifyTeachingRewards(c, teachingId) {
    const catalog = c.activityCatalog
    for (const event of catalog.rows) {
        if (event.type !== 110 || catalog.guideIssues.has(event.id) || !catalog.active(event, c.state, c.now)) continue
        const rewardId = coursesFor(c.tables, event).get(teachingId)
        if (!rewardId || readDraftField(c.state, 'activities')?.[event.id]?.claims?.includes(rewardId)) continue
        if (catalog.due(c.state, c.now)) return catalog.notify(c, true)
        catalog.notifyOne(c, event)
    }
}
