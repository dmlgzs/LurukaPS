import {
    growupTrialAttributeChanges,
    growupTrialRewardEffects,
    applyGrowupTrialOtherRewards,
} from './growup-trial-rewards.js'
import { settleGrowupExamFinance } from './growup-finance.js'
import { growupTrialAvailable } from './growup-definition-index.js'
import { commitPermanentEnding } from './growup-permanent.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupArchiveSnapshot } from './growup-archive.js'
import { cultTrialAttributeChanges } from './growup-reward-modifiers.js'
import { growupDayStartPresentation } from './growup-status-presentation.js'

export function sweepCultTrial(c, r, catalog) {
    ensure(!r.archive_id, 'Archived endless cultivation cannot be swept', ErrorCode.CultTrailCannotSweep)
    const { row, entry } = catalog.require(c.state, c.now, r.activity_id, [60]),
        system = catalog.growup,
        g = system.ensure(entry, row.systemId),
        trial = catalog.tables
            .get('game_events_cul_trial')
            .find((x) => x.systemId === row.systemId && x.trialId === r.trial_id)
    ensure(
        trial && [1, 2, 3].includes(trial.phase),
        'This cultivation trial cannot be swept',
        ErrorCode.CultTrailCannotSweep,
    )
    ensure(
        !row.guideTaskId || catalog.taskDone(c.state, row.guideTaskId),
        'Complete cultivation guide first',
        ErrorCode.ActivityGrowUpCondLimit,
    )
    if (!g.cur_starting_id && entry.growupRuntime?.bankruptcy?.trial_id === trial.trialId) return {}
    const receipt = g.guid + ':' + trial.trialId
    if (c.state.acceptedCultTrials?.[receipt] && g.cur_starting_id > 0) return {}
    ensure(
        g.cur_starting_id > 0 && g.cur_stage === trial.phase && g.cur_growup_trail_stage === trial.phase,
        'Cultivation sweep does not match the current examination',
        ErrorCode.CultTrailStageNotEqual,
    )
    ensure(g.select_trail_id > 0, 'Select a cultivation examination first', ErrorCode.CultTrailNotSelectTrial)
    ensure(
        g.select_trail_id === trial.trialId,
        'Cultivation examination selection differs',
        ErrorCode.CultTrailSelectTrialNotEqual,
    )
    ensure(
        growupTrialAvailable(g, trial) && system.condition(trial.condition, g),
        'Cultivation examination is locked',
        ErrorCode.CultTrailNotUnlock,
    )
    ensure(
        !c.state.cultTrial && !c.state.storyCampaign && !c.state.entrust?.run && !c.state.multiCampaign,
        'Finish the active dungeon before sweeping cultivation',
        ErrorCode.CultTrailCannotSweep,
    )
    const history = entry.growupArchive?.trails?.find((x) => x.trail_id === trial.trialId)
    ensure(history?.star >= 3, 'Cultivation trial has no three-star battle history', ErrorCode.CultTrailNotReachSweep)
    const total = g.growup_train_attr.reduce((n, x) => n + x.attr_value, 0),
        ranks = catalog.tables.get('game_events_cul_rank'),
        rank = Math.max(1, ...ranks.filter((x) => total >= x.needTotalAttr).map((x) => x.rank)),
        coefficient = ranks.filter((x) => total > x.needTotalAttr).at(-1)?.coefficient ?? ranks[0]?.coefficient
    ensure(
        rank >= trial.rankLevel,
        'Cultivation attributes have not reached sweep rank',
        ErrorCode.CultTrailNotReachSweep,
    )
    const skips = String(trial.skipScore).split('|').map(Number),
        effects = growupTrialRewardEffects(catalog.tables, trial, 3),
        bonus = Number(String(trial.finalscore).split('|')[2])
    ensure(
        skips.length >= 3 &&
            Number.isSafeInteger(skips[2]) &&
            skips[2] >= 0 &&
            effects.length > 0 &&
            Number.isSafeInteger(bonus) &&
            bonus >= 0,
        'Cultivation sweep settlement configuration unavailable',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    const daySnapshot = {
            train_attrs: structuredClone(g.growup_train_attr),
            statuses: structuredClone(g.growup_status),
        },
        changes = growupTrialAttributeChanges(c.tables, g, trial, 3)
    for (const change of changes)
        g.growup_train_attr.find((x) => x.attr_id === change.attr_id).attr_value += change.attr_value
    // 06005073 uses the table's third skipScore and a three-star UI result.
    // This is a configured sweep result, never a new live battle record.
    ensure(
        Number.isSafeInteger(coefficient) && coefficient > 0,
        'Cultivation score coefficient unavailable',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    g.trails[trial.phase - 1] = {
        trail_id: trial.trialId,
        star: 3,
        score: String(skips[2]),
        rate: coefficient,
        guid: g.guid,
    }
    applyGrowupTrialOtherRewards(system, g, trial, 3, c.randomInt)
    const financial = settleGrowupExamFinance(system, entry, row.systemId, trial.phase, c.now, trial.trialId)
    if (financial.bankrupt) {
        c.state.acceptedCultTrials = { ...c.state.acceptedCultTrials, [receipt]: true }
        catalog.notify(c, true)
        return {}
    }
    applyGrowupTrialOtherRewards(system, g, trial, 3, c.randomInt, true)
    g.final_score = String(BigInt(g.final_score ?? '0') + BigInt(bonus))
    c.state.acceptedCultTrials = { ...c.state.acceptedCultTrials, [receipt]: true }
    if (trial.phase === 3) {
        const completed = system.finish(g, row.systemId, trial)
        commitPermanentEnding(c, catalog, row, entry, completed, 'sweep-completion')
    } else {
        system.completeTrialDay(entry, row.systemId, c.randomInt)
    }
    c.pushBefore('CSProtoActivityGrowUpAttrChangeSync', {
        activity_id: row.id,
        change_type: 3,
        growup_attr_change: changes,
    })
    catalog.notify(c, true)
    if (trial.phase !== 3)
        c.pushBefore('CSProtoActivityGrowUpDayChangeSync', {
            activity_id: row.id,
            snapshot: growupDayStartPresentation(c.tables, daySnapshot),
        })
    c.pushBefore('CSProtoSyncArchiveGrowupData', growupArchiveSnapshot(catalog, c.state, [row.id]))
    return {}
}
