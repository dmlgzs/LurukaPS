import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

export function activityTeachingCourse(tables, activityId, teachingId) {
    const event = tables.find('game_events', activityId)
    if (!event || event.type !== 110 || !positive(teachingId)) return false
    const config = tables.find('game_events_hero_trial', event.systemId)
    ensure(config, 'Activity teaching configuration is unavailable', ErrorCode.ActivityExConfNone)
    const ids = String(config.listId ?? '')
        .split('|')
        .map(Number)
    ensure(
        ids.length > 0 && ids.every(positive) && new Set(ids).size === ids.length,
        'Activity teaching course list is malformed',
        ErrorCode.GameConfig,
    )
    const courses = ids.map((id) => {
        const member = tables.find('game_events_hero_trial_list', id)
        const train = tables.get('train_task').find((row) => row.taskid === member?.trainTaskId)
        ensure(member && train, 'Activity teaching course configuration is unavailable', ErrorCode.TrainTaskConfNone)
        ensure(
            train.groupType === 2 && train.heroId === id,
            'Activity teaching hero binding is malformed',
            ErrorCode.GameConfig,
        )
        return train.taskid
    })
    return courses.includes(teachingId)
}

function records(state, activityId) {
    const ledger = state.activityTeachingRecords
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
    if (activityId !== contextActivityId || !activityTeachingCourse(tables, activityId, teachingId)) return false
    return records(state, activityId).includes(teachingId)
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
