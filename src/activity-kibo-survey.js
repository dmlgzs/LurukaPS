import policy from '../configs/kibo-survey-policy.json' with { type: 'json' }
import handbookPolicy from '../configs/pet-handbook-report-policy.json' with { type: 'json' }
import { handbookObtainCount } from './pet-handbook-obtains.js'
import { activityWindow } from './activity-access.js'
import { parseFinishCondition } from './finish-condition-parser.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

const models = new WeakMap(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    positive = (n) => uint(n) && n > 0
function model(tables, systemId) {
    let cache = models.get(tables)
    if (!cache) models.set(tables, (cache = new Map()))
    if (cache.has(systemId)) return cache.get(systemId)
    const activities = tables.get('game_events').filter((r) => r.type === 130 && r.systemId === systemId)
    if (activities.length !== 1) return null
    ensure(
        policy.version === 1 &&
            policy.approved === true &&
            policy.origin === 'LOCAL' &&
            policy.officiallyVerified === false &&
            policy.inventoryBackfill === false &&
            policy.history === 'trusted-handbook-obtains-or-paid-report-lower-bound' &&
            JSON.stringify(policy.sources) === JSON.stringify(handbookPolicy.sources),
        'Invalid kibo survey acquisition policy',
        ErrorCode.GameConfig,
    )
    const days = tables
            .get('game_events_kibo_survey')
            .filter((r) => r.groupId === systemId)
            .toSorted((a, b) => a.unlockTime - b.unlockTime || a.id - b.id),
        byId = new Map(),
        pets = new Set(),
        hour = Number(tables.get('game').find((r) => r.title === 'DAILY_REFRESH_TIME')?.value)
    ensure(
        days.length > 0 && Number.isInteger(hour) && hour >= 0 && hour < 24,
        'Kibo survey calendar configuration is unavailable',
        ErrorCode.GameConfig,
    )
    const rewards = new Map(tables.get('game_events_reward').map((r) => [r.id, r]))
    const rows = days.map((row, index) => {
        ensure(
            positive(row.id) && !byId.has(row.id) && row.unlockTime === index + 1,
            'Invalid kibo survey day definition',
            ErrorCode.GameConfig,
        )
        const missions = String(row.kiboMission)
            .split('|')
            .map((text) => {
                const args = text.split('#').map(Number),
                    [petId, target, score] = args,
                    pet = tables.find('pet', petId)
                ensure(
                    args.length === 3 && args.every(positive) && pet?.iconographyshow === 1 && pet.iconographyTaskId,
                    'Kibo survey mission or handbook source is unavailable',
                    ErrorCode.GameConfig,
                )
                pets.add(petId)
                return { petId, target, score }
            })
        const maximum = missions.reduce((sum, m) => sum + m.target * m.score, 0),
            rewardIds = String(row.rewardid).split('|').map(Number)
        ensure(
            new Set(missions.map((m) => m.petId)).size === missions.length &&
                positive(maximum) &&
                rewardIds.length > 0 &&
                rewardIds.every(positive) &&
                new Set(rewardIds).size === rewardIds.length,
            'Invalid kibo survey mission or reward list',
            ErrorCode.GameConfig,
        )
        for (const id of rewardIds) {
            const reward = rewards.get(id),
                ast = parseFinishCondition(reward?.finishCondition),
                tokens = ast?.type === 'leaf' ? ast.tokens : []
            ensure(
                reward?.groupId === activities[0].id &&
                    tokens.length === 4 &&
                    tokens[0] === 81011 &&
                    tokens[1] === systemId &&
                    tokens[2] === row.id &&
                    positive(tokens[3]) &&
                    tokens[3] <= maximum &&
                    reward.para === tokens[3],
                'Kibo survey reward condition configuration is unavailable',
                ErrorCode.ActivityRewardConfNone,
            )
        }
        const result = { ...row, missions, maximum }
        byId.set(row.id, result)
        return result
    })
    const result = { activity: activities[0], days: rows, byId, pets, hour }
    cache.set(systemId, result)
    return result
}

// Same +8 calendar and reset hour as moduleActivitySurveyGE:GetCurDay.
export function kiboSurveyCalendar(start, now, hour, days) {
    ensure(
        uint(start) && uint(now) && Number.isInteger(hour) && hour >= 0 && hour < 24 && positive(days),
        'Invalid kibo survey calendar input',
        ErrorCode.GameConfig,
    )
    const key = (time) => Math.floor((time + (8 - hour) * 3600) / 86400)
    return {
        day: Math.max(1, Math.min(days, key(now) - key(start) + 1)),
        refresh: Math.min(0xffffffff, (key(now) + 1) * 86400 - (8 - hour) * 3600),
    }
}
function snapshot(tables, state, group, now, facts) {
    const key = `kibo-survey:${group.activity.id}`
    if (facts.has(key)) return facts.get(key)
    const window = activityWindow(tables, group.activity, now),
        calendar = kiboSurveyCalendar(window.start_time, now, group.hour, group.days.length),
        counts = new Map(),
        handbook = readDraftField(state, 'petHandbook')
    for (const id of group.pets) {
        const row = handbook?.[id]
        ensure(
            row === undefined || (row && typeof row === 'object' && !Array.isArray(row) && row.pet_id === id),
            'Kibo survey handbook source is malformed',
            ErrorCode.GameConfig,
        )
        counts.set(id, row ? handbookObtainCount(row) : 0)
    }
    let taskCount = 0
    const data = group.days.map((day) => {
        const unlocked = now >= window.start_time && calendar.day >= day.unlockTime
        let score = 0
        const data = day.missions.map((m) => {
            const num = Math.min(m.target, counts.get(m.petId))
            if (unlocked) {
                score += num * m.score
                if (num === m.target) taskCount++
            }
            return { kibo_id: m.petId, num }
        })
        return { survey_id: day.id, score, data }
    })
    const result = { data, taskCount }
    facts.set(key, result)
    return result
}
export function kiboSurveySnapshot(tables, state, activityId, now, facts = new Map()) {
    const activity = tables.find('game_events', activityId),
        group = activity?.type === 130 && model(tables, activity.systemId)
    ensure(
        group && group.activity.id === activityId,
        'Kibo survey activity configuration unavailable',
        ErrorCode.GameConfig,
    )
    // Current Lua consumes data; native HasNewDay calls that Lua helper.
    // Optional refresh_time/day_count meanings have not been recovered.
    return { data: snapshot(tables, state, group, now, facts).data }
}
export function kiboSurveyScoreRule(tables, tokens, activityId) {
    if (tokens.length !== 4 || tokens[0] !== 81011 || !tokens.slice(1).every(positive)) return false
    const group = model(tables, tokens[1]),
        day = group?.byId.get(tokens[2])
    return !!day && group.activity.id === activityId && tokens[3] <= day.maximum
}
export function kiboSurveyScoreValue(tables, state, tokens, activityId, now, facts = new Map()) {
    if (!kiboSurveyScoreRule(tables, tokens, activityId)) return null
    return snapshot(tables, state, model(tables, tokens[1]), now, facts).data.find((r) => r.survey_id === tokens[2])
        .score
}
export function kiboSurveyTaskRule(tables, tokens) {
    if (tokens.length !== 3 || tokens[0] !== 81012 || !tokens.slice(1).every(positive)) return false
    const group = model(tables, tokens[1])
    return !!group && tokens[2] <= group.days.reduce((sum, day) => sum + day.missions.length, 0)
}
// The survey day, which decides what counts. It changes with time alone.
export function kiboSurveyPeriod(tables, systemId, now) {
    const group = model(tables, systemId)
    if (!group) return ''
    const start = activityWindow(tables, group.activity, now).start_time
    return now >= start ? kiboSurveyCalendar(start, now, group.hour, group.days.length).day : 0
}
export function kiboSurveyTaskValue(tables, state, systemId, now, facts = new Map()) {
    const group = model(tables, systemId)
    return group ? snapshot(tables, state, group, now, facts).taskCount : null
}
