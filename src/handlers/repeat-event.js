import { repeatEntryPlan, repeatSnapshot, repeatTaskSnapshot, repeatClaimableTasks } from '../repeat-event.js'
import { claimRepeatFirstPass } from '../repeat-event-rewards.js'
import { startEntrust } from './entrust.js'
import { ensure } from './common.js'
import { ErrorCode } from '../error-codes.js'

export function registerRepeatEvent(on) {
    on('RepeatEventGetTaskReward', (c, request) => {
        const rows = repeatClaimableTasks(c, request.u32s ?? [])
        const result = { rewards: [] },
            groups = new Map()
        for (const row of rows) {
            if (!groups.has(row.event_id)) groups.set(row.event_id, [])
            groups.get(row.event_id).push(row.task_id)
        }
        ensure(
            typeof c.activityCatalog?.claimRewards === 'function',
            'Activity reward delivery is unavailable',
            ErrorCode.FunctionClosed,
        )
        for (const [activity_id, reward_id_list] of groups) {
            const claimed = c.activityCatalog.claimRewards(c, { activity_id, reward_id_list })
            result.rewards.push(...claimed.rewards)
            if (claimed.src !== undefined) result.src = claimed.src
        }
        c.pushBefore('CSProtoRepeatEventTaskModify', repeatTaskSnapshot(c.tables, c.state, c.activityCatalog, c.now))
        return result
    })
    on('RepeatEventEnterLevelReq', (c, request) => {
        const plan = repeatEntryPlan(c, request)
        const result = startEntrust(c, plan.dungeonId, false, 'repeat', { repeatPlan: plan })
        c.pushBefore('CSProtoRepeatEventSync', repeatSnapshot(c.state, c.activityCatalog, c.now))
        return result
    })
    on('RepeatEventReEnterLevelReq', (c, request) => {
        const plan = repeatEntryPlan(c, request)
        const run = c.state.entrust?.run
        ensure(
            run?.kind === 'repeat' &&
                run.map_id === c.state.world.map_id &&
                ['activity', 'chapter', 'level', 'mode'].every((key) => run.repeat_event?.[key] === plan[key]),
            'The requested repeat challenge is not active',
            ErrorCode.RepeatEventLevelMapInvalid,
        )
        claimRepeatFirstPass(c)
        const result = startEntrust(c, plan.dungeonId, true, 'repeat', { repeatPlan: plan })
        if (c.state.entrust.run.instance_id !== run.instance_id)
            c.pushBefore('CSProtoRepeatEventSync', repeatSnapshot(c.state, c.activityCatalog, c.now))
        return result
    })
}
