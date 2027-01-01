import { prepareBattlePass } from './battle-pass.js'
import { battlePassTaskDeadline, initializeBattlePassPeriods, seasonTasks } from './battle-pass-tasks.js'

const groups = ['day', 'week', 'forever']

// 18000 starts a new snapshot. Before map entry, 18006 updates individual
// tasks while 18007 replaces both level-reward sets (0601d014).
export function capturedBattlePass(tables, login, at) {
    const index = login.findLastIndex((packet) => packet.name === 'SCProtoBattlePassSync')
    if (index < 0) return
    const full = login[index].data
    const info = full.info
    const draft = {}
    const prepared = info && prepareBattlePass(tables, draft, at)
    if (!prepared || prepared.season.row.id !== info.battlepass_id) return
    const p = initializeBattlePassPeriods(tables, draft, prepared, at)
    const { ledger, season } = prepared
    const sameWeek = !full.week_end_time || full.week_end_time === '0' || full.week_end_time === String(p.weekEnd)
    const rows = new Map(seasonTasks(p.model, season).map((row) => [row.id, row]))
    const tasks = new Map()
    function remember(item, type) {
        const row = rows.get(item.task_id)
        if (!row || (type && row.type !== type) || (!sameWeek && row.type <= 2)) return
        const end = battlePassTaskDeadline(row, p, season)
        if (item.end_time && item.end_time !== '0' && item.end_time !== String(end)) return
        if (item.state === 4) tasks.delete(row.id)
        else if ([0, 1, 2, 3].includes(item.state ?? 0)) tasks.set(row.id, item)
    }
    for (const [group, name] of groups.entries()) {
        for (const item of info[name + '_task'] ?? []) remember(item, group + 1)
    }
    let progress = info,
        rewards = info
    for (let i = index + 1; i < login.length; i++) {
        const { name, data } = login[i]
        if (name === 'SCProtoBattlePassLevelRewardSync') rewards = data
        else if (name === 'SCProtoBattlePassLevelExpPaySync' || name === 'SCProtoBattlePassBatchTaskSync') {
            const update = name === 'SCProtoBattlePassLevelExpPaySync' ? data : data.info
            if (update?.battlepass_id && update.battlepass_id !== info.battlepass_id) continue
            if (update) progress = { ...progress, ...update }
            for (const item of data.one_task ?? []) remember(item)
        }
    }
    Object.assign(ledger, {
        level: progress.level,
        exp: progress.exp ?? 0,
        curr_week_exp: sameWeek ? (progress.curr_week_exp ?? 0) : 0,
        pay_state: progress.pay_state ?? 0,
        is_refund: !!info.is_refund,
        free: [...new Set(rewards.recved_free_rewards ?? [])],
        paid: [...new Set(rewards.recved_pay_rewards ?? [])],
    })
    for (const [id, item] of tasks) {
        const row = rows.get(id),
            period = p.tasks[groups[row.type - 1]]
        if (item.state === 2) period.claimed.push(id)
        if (!row.supported || item.state === 3) continue
        const count = item.state === 1 || item.state === 2 ? row.param : (item.curr_count ?? 0)
        if (!Number.isSafeInteger(count) || count <= 0 || count > row.param) continue
        if (row.event) period.counts[row.eventKey] = Math.max(period.counts[row.eventKey] ?? 0, count)
        else if ([15099, 12018, 15010, 12251, 81000].includes(row.kind)) {
            // Typed counters cannot be reconstructed from one aggregate.
            // Keep a task-local base until this period expires. New events
            // still use normal matching, including material tags and difficulty.
            const base = (period.captured ??= {})
            base[id] = { condition: row.condition, count }
        }
        // Activity, abyss, survey, ending and story predicates already have
        // their own saved source. Adding the observed value would double it.
    }
    return draft
}
