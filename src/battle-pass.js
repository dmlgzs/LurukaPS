import { readDraftField } from './dirty-rows.js'
import { battlePassTaskSnapshot, prepareBattlePassTaskPeriods } from './battle-pass-tasks.js'
import activityPolicy from '../configs/activity-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { configTime } from './shops.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
export function battlePassRow(name, original) {
    return { ...original }
}
const catalogues = new WeakMap()
export function battlePassModel(tables) {
    if (!catalogues.has(tables)) {
        const constants = new Map(tables.get('mall_game').map((r) => [r.title, r.value]))
        const initial = Number(constants.get('BATTLE_PASS_INITIAL_LEVEL'))
        ensure(
            Number.isSafeInteger(initial) && initial > 0,
            'Invalid battle pass initial level',
            ErrorCode.BattlePassConfInvalid,
        )
        const seasons = tables.get('battle_pass').map((original) => {
            const row = battlePassRow('battle_pass', original)
            const rewards = tables
                .get('battle_pass_reward')
                .filter((r) => r.teamId === row.rewardId)
                .sort((a, b) => a.level - b.level)
            ensure(
                rewards.length > 0 && rewards.every((r, i) => r.level === i + 1) && initial <= rewards.length,
                'Invalid battle pass reward levels',
                ErrorCode.BattlePassConfInvalid,
            )
            return {
                row,
                start: configTime(row.startTime),
                end: configTime(row.endTime),
                rewards,
                maxLevel: rewards.length,
            }
        })
        seasons.sort((a, b) => a.start - b.start)
        catalogues.set(tables, { seasons, initial, constants })
    }
    return catalogues.get(tables)
}
export function activeBattlePass(tables, now) {
    let current = null
    const { seasons } = battlePassModel(tables)
    for (const [i, season] of seasons.entries()) {
        if (season.start > now) break
        let effectiveEnd = season.end
        if (!effectiveEnd || effectiveEnd < now) {
            // LOCAL extensions stop before the next scheduled season. Real
            // overlapping windows remain configuration errors.
            const next = seasons[i + 1]
            if (next && next.start <= now) continue
            effectiveEnd = configTime(season.end ? activityPolicy.expiredEndTime : activityPolicy.missingTimeEndTime)
            if (next) effectiveEnd = Math.min(effectiveEnd, next.start - 1)
        }
        if (now > effectiveEnd) continue
        ensure(!current, 'Ambiguous active battle pass seasons', ErrorCode.BattlePassConfInvalid)
        current = { ...season, effectiveEnd }
    }
    return current
}
const validLedger = (season, ledger) =>
    Number.isSafeInteger(ledger.level) &&
    ledger.level >= 1 &&
    ledger.level <= season.maxLevel &&
    [ledger.exp, ledger.curr_week_exp].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) &&
    [0, 1, 2].includes(ledger.pay_state) &&
    Array.isArray(ledger.free) &&
    Array.isArray(ledger.paid)
export function prepareBattlePass(tables, state, now) {
    const season = activeBattlePass(tables, now)
    if (!season) return null
    const root = (state.battlePass ??= { version: 1, seasons: {} })
    ensure(
        root.version === 1 && root.seasons && typeof root.seasons === 'object',
        'Invalid saved battle pass state',
        ErrorCode.GameConfig,
    )
    const key = season.row.id + ':' + season.start
    const ledger = (root.seasons[key] ??= {
        level: battlePassModel(tables).initial,
        exp: 0,
        curr_week_exp: 0,
        pay_state: 0,
        free: [],
        paid: [],
        tasks: {},
    })
    root.activeKey = key
    ensure(validLedger(season, ledger), 'Invalid saved battle pass progression', ErrorCode.GameConfig)
    return { season, ledger, key }
}
export function battlePassExpCurve(tables, season) {
    const curve = Number(
        battlePassModel(tables).constants.get(
            season.row.shorttermTip === 1 ? 'BATTLE_PASS_LEVEL_UP_SHORTTERM_EXP' : 'BATTLE_PASS_LEVEL_UP_EXP',
        ),
    )
    ensure(
        Number.isSafeInteger(curve) && curve > 0,
        'Invalid battle pass XP configuration',
        ErrorCode.BattlePassConfInvalid,
    )
    return curve
}
// The prepared ledger for callers that only read it, or null when preparing
// would have to write.
export function readBattlePass(tables, state, now) {
    const season = activeBattlePass(tables, now),
        root = season && readDraftField(state, 'battlePass'),
        key = season && season.row.id + ':' + season.start,
        ledger = root?.seasons?.[key]
    return root?.version === 1 && root.activeKey === key && ledger && validLedger(season, ledger)
        ? { season, ledger, key }
        : null
}
export function battlePassInfo(prepared) {
    if (!prepared) return { battlepass_id: 0 }
    const { season, ledger } = prepared
    return {
        battlepass_id: season.row.id,
        level: ledger.level,
        exp: ledger.exp,
        curr_week_exp: ledger.curr_week_exp,
        pay_state: ledger.pay_state,
        recved_free_rewards: ledger.free,
        recved_pay_rewards: ledger.paid,
        is_refund: !!ledger.is_refund,
        day_task: [],
        week_task: [],
        forever_task: [],
    }
}
export function battlePassSnapshot(tables, state, now) {
    const prepared = prepareBattlePass(tables, state, now)
    const tasks = battlePassTaskSnapshot(tables, state, now, prepared)
    return fullBattlePassSnapshot(prepared, tasks)
}
export function fullBattlePassSnapshot(prepared, tasks) {
    if (prepared) {
        prepared.ledger.publishedTimedTasks = tasks.timedTasks
        prepared.ledger.publishedWeekEnd = tasks.weekEnd
        prepared.ledger.publishedSeasonEnd = prepared.season.effectiveEnd
    }
    return {
        info: {
            ...battlePassInfo(prepared),
            day_task: tasks.day_task,
            week_task: tasks.week_task,
            forever_task: tasks.forever_task,
        },
        week_end_time: String(tasks.weekEnd),
        battlepass_end_time: prepared ? String(prepared.season.effectiveEnd) : '0',
    }
}
export function requireBattlePass(c) {
    const prepared = prepareBattlePass(c.tables, c.state, c.now)
    ensure(prepared, 'No active battle pass', ErrorCode.BattlePassNotFond)
    return prepareBattlePassTaskPeriods(c.tables, c.state, c.now, prepared)
}
export function publishBattlePassRewards(c, ledger) {
    c.pushBefore('SCProtoBattlePassLevelRewardSync', {
        recved_free_rewards: ledger.free,
        recved_pay_rewards: ledger.paid,
    })
}
export function isStoredBattlePassSoulGift(tables, row) {
    if (row.soulessenceMark !== 1) return false
    const rewards = parseRewards(row.advancedReward)
    if (rewards.length !== 1 || rewards[0].itemtype !== 3 || rewards[0].itemnum <= 0) return false
    // Current PageBattlePassSoulEssenceSelect consumes an already-owned
    // useType28 item through6030. The tier mark no longer implies18011.
    return tables.find('common_item', rewards[0].itemid)?.useType === 28
}
// Replaced, not edited: a progress event in the same request copies the
// ledger without its lists, which then still belong to the published player.
export const claimedLevels = (saved, levels) => [...saved, ...levels].sort((a, b) => a - b)
export function claimBattlePassLevel(c, r) {
    const { season, ledger } = requireBattlePass(c)
    ensure(
        Number.isSafeInteger(r.level) && r.level > 0 && r.level <= season.maxLevel && r.level <= ledger.level,
        'Battle pass level is not reached',
        ErrorCode.BattlePassLevelExceeded,
    )
    const paid = !!r.is_paid,
        row = season.rewards[r.level - 1]
    if (paid) {
        ensure(!ledger.is_refund, 'Battle pass premium is refunded', ErrorCode.BattlePassRefund)
        ensure(ledger.pay_state > 0, 'Battle pass premium is not purchased', ErrorCode.BattlePassNotPaid)
        ensure(
            !row.soulessenceMark || isStoredBattlePassSoulGift(c.tables, row),
            'Battle pass soul essence requires explicit selection',
            ErrorCode.InvalidArgument,
        )
    }
    const key = paid ? 'paid' : 'free'
    if (ledger[key].includes(r.level)) {
        publishBattlePassRewards(c, ledger)
        return { rewards: [] }
    }
    const rewards = grantRewards(c.tables, c.state, parseRewards(paid ? row.advancedReward : row.commonReward))
    ledger[key] = claimedLevels(ledger[key], [r.level])
    publishBattlePassRewards(c, ledger)
    return { rewards, src: rewardSource(c.tables, paid ? 'battlePassPaidLevel' : 'battlePassFreeLevel') }
}
