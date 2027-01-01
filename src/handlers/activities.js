import { finishConditionHasKind } from '../finish-condition-engine.js'
import { registerKiboTours } from './kibo-tours.js'
import { pushPermanent } from '../growup-permanent.js'
import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { ActivityCatalog } from '../activities.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { queueGrantedHeroes } from '../hero-change-sources.js'
import { WorldObjectCatalog } from '../world-objects.js'
import { submitActivityItems } from '../activity-submit-items.js'
import { rewardSource } from '../reward-source.js'
import { firstSoulessenceAcquisition } from '../soulessence-acquisition.js'
import { cultivationRewardCards } from '../reward-display.js'
import { creditActivityCurrency, rollActivityRewardDrop } from '../activity-drop-currency.js'
import { activityConditionUnlocked } from '../activity-access.js'
import { claimAttendance } from '../activity-version-sign.js'
import { claimActivityFollow } from '../activity-follow.js'
import { appShareRewardId } from '../activity-app-share.js'
import { repeatTaskSnapshot } from '../repeat-event.js'

export function registerActivities(on, tables, options = {}) {
    const catalog = new ActivityCatalog(tables, options),
        drops = new WorldObjectCatalog(tables)
    registerKiboTours(on, catalog)
    const activityTables = catalog.tables
    on('ActivityVersionSign', (c, r) => claimAttendance(c, catalog, r.activity_id ?? r.u32, 4, r.reward_bit))
    on('ActivityFollowReward', (c, r) => claimActivityFollow(c, catalog, r, drops))
    const publish = (c) => catalog.notify(c, true)
    const grant = (c, items) => {
        const rewards = grantRewards(tables, c.state, items)
        queueGrantedHeroes(c, rewards)
        return rewards
    }
    on('ActivityConditionOpen', (c, r) => {
        const row = catalog.rows.find((x) => x.id === r.u32)
        ensure(row, 'Unknown activity', ErrorCode.ActivityNotFond)
        catalog.requireGuideConfiguration(row)
        const window = catalog.window(row, c.now)
        ensure(
            c.now >= window.start_time && c.now <= window.end_time,
            'Activity is outside its time window',
            ErrorCode.ActivityNotOpen,
        )
        const quick = row.quickUnlockS ?? row.quickUnlock
        ensure(quick, 'Activity does not allow quick unlock', ErrorCode.ActivityQuickUnlockNotAllow)
        for (const text of String(quick).split('|')) {
            const rule = text.split('#').map(Number)
            ensure(
                [2004, 2007, 12045].includes(rule[0]),
                'Activity quick unlock condition is not implemented',
                ErrorCode.FunctionClosed,
            )
            ensure(
                rule.length === (rule[0] === 12045 ? 3 : 2) &&
                    rule.every((value) => Number.isSafeInteger(value) && value > 0),
                'Invalid activity quick unlock condition',
                ErrorCode.GameConfig,
            )
        }
        const entry = catalog.entry(c.state, row.id)
        if (entry.quick_unlock_status !== 1) {
            ensure(
                activityConditionUnlocked(quick, c.state, activityTables),
                'Activity quick unlock conditions are not met',
                ErrorCode.ActivityQuickUnlockNotAllow,
            )
            ensure(
                catalog.unlocked({ ...row, condition: quick, conditionS: quick }, c.state),
                'Activity system is locked',
                ErrorCode.ActivityNotOpen,
            )
            entry.quick_unlock_status = 1
        }
        publish(c)
        return {}
    })
    on('ActivityGet', (c) => {
        pushPermanent(c, catalog)
        // GlobalData's ending book is a separate client cache used by 80003/4/6.
        // Resend on explicit initialization even if this account synced before.
        catalog.syncGrowupHistory(c, true)
        for (const row of catalog.rows.filter((x) => x.type === 60)) {
            const entry = c.state.activities?.[row.id]
            if (entry?.growup?.cur_starting_id && catalog.active(row, c.state, c.now)) {
                catalog.growup.prepare(entry, row.systemId, c.randomInt)
                c.pushBefore('CSProtoSyncGrowupTrainAssistCharData', catalog.growupAssistants(row.id, entry.growup))
            }
        }
        catalog.rankFacts(c, [
            ...new Set(
                catalog.rewards
                    .filter((row) => finishConditionHasKind(row.finishCondition, 80008))
                    .map((row) => row.groupId),
            ),
        ])
        const snapshot = catalog.snapshot(c.state, c.now, c)
        c.pushBefore('CSProtoSyncCommonTimeConf', catalog.commonTimes(c.now, c.state))
        c.pushBefore('CSProtoActivitySync', snapshot)
        const nday = catalog.nday(c.state, c.now)
        if (nday) c.pushBefore('SCProtoNDayInfoSync', nday)
        return { confs: snapshot.confs }
    })
    on('ActivityDailySign', (c, r) => claimAttendance(c, catalog, r.activity_id ?? r.u32, 3, r.reward_bit))
    on('ActivitySign', (c, r) => {
        const { entry } = catalog.require(c.state, c.now, r.u32, [1])
        entry.sign.hidden = true
        publish(c)
        return {}
    })
    const claimRewards = (c, r, sharing = false) => {
        const { row: event, entry } = catalog.require(c.state, c.now, r.activity_id, sharing ? [140] : undefined)
        const share = appShareRewardId(event)
        if (sharing) {
            const row = catalog.rewardById.get(share)
            ensure(
                share && row?.groupId === event.id && row.dropId === String(share),
                'Activity share reward configuration is unavailable',
                ErrorCode.ActivityRewardConfNone,
            )
        }
        if (event.type === 100) {
            const prior = c.state.repeatEvent?.events?.[event.id]?.claimed_tasks ?? []
            ensure(
                Array.isArray(prior) && prior.every((id) => Number.isSafeInteger(id) && id > 0),
                'Invalid repeat task claim history',
                ErrorCode.GameConfig,
            )
            // Both reward interfaces settle the same current table rows.
            // Keep old unknown IDs in their source ledger without remapping.
            for (const id of prior)
                if (catalog.rewardById.get(id)?.groupId === event.id && !entry.claims.includes(id))
                    entry.claims.push(id)
        }
        const selection = sharing ? [share] : r.reward_id_list
        ensure(selection?.length > 0 && selection.length <= 100, 'Missing activity reward selection')
        const rows = [...new Set(selection)].map((id) => {
            const row = catalog.rewardById.get(id)
            ensure(row && row.groupId === r.activity_id, 'Reward does not belong to activity')
            return row
        })
        const rankFacts = catalog.rankFacts(
            c,
            rows.some((row) => !entry.claims.includes(row.id) && finishConditionHasKind(row.finishCondition, 80008))
                ? [r.activity_id]
                : [],
        )
        const facts = new Map()
        for (const row of rows) {
            if (!entry.claims.includes(row.id)) {
                if (row.id === share) {
                    ensure(sharing, 'Activity share is required', ErrorCode.ActivityRewardStateError)
                    if (!row.finishCondition) continue
                }
                const result = catalog.finishConditionResult(
                    row.finishCondition,
                    c.state,
                    r.activity_id,
                    rankFacts,
                    c.now,
                    true,
                    row.para,
                    facts,
                )
                ensure(
                    result.complete === true,
                    'Activity reward conditions not complete',
                    [61014, 80008, 16083, 81011].some((kind) => finishConditionHasKind(row.finishCondition, kind))
                        ? ErrorCode.ActivityRewardStateError
                        : ErrorCode.InvalidArgument,
                )
            }
        }
        const rewards = []
        const firstSouls = event.type === 60 ? new Map() : null
        const grantBatch = (items) => {
            if (firstSouls) {
                // Read the existing acquisition sidecar before the grant records ownership.
                for (const { itemtype, itemid } of items) {
                    if (itemtype === 9 && !firstSouls.has(itemid))
                        firstSouls.set(itemid, firstSoulessenceAcquisition(c.state, itemid))
                }
            }
            rewards.push(...grant(c, items))
            // The card shows its own running total beside the spendable balance.
            if (event.showPtMax === 1)
                for (const { itemtype, itemid, itemnum } of items)
                    if (itemtype === 10 && itemid === event.ptCurrencyId)
                        creditActivityCurrency(c.state, event.id, itemid, itemnum)
        }
        for (const row of rows) {
            if (entry.claims.includes(row.id)) continue
            // dropId is the server reward pool; rewardShow is only a display preview.
            if (row.dropId) {
                for (const id of String(row.dropId).split('|')) {
                    const rolled = rollActivityRewardDrop(
                        tables,
                        c.state,
                        r.activity_id,
                        Number(id),
                        drops,
                        c.randomInt,
                    )
                    grantBatch(rolled.ordinary)
                    rewards.push(...rolled.activity)
                }
            } else grantBatch(parseRewards(row.reward))
            if (finishConditionHasKind(row.finishCondition, 80008)) {
                const value = rankFacts.get(r.activity_id)
                ensure(value, 'Cultivation rank claim has no current participation', ErrorCode.ActivityDataNone)
                ensure(
                    entry.cultRankClaims === undefined ||
                        (entry.cultRankClaims &&
                            typeof entry.cultRankClaims === 'object' &&
                            !Array.isArray(entry.cultRankClaims)),
                    'Invalid cultivation rank claim receipts',
                    ErrorCode.GameConfig,
                )
                entry.cultRankClaims = {
                    ...entry.cultRankClaims,
                    [row.id]: {
                        version: 1,
                        period_key: value.period_key,
                        score: value.score,
                        qualification: value.qualification,
                        ...(value.ranked ? { rank: value.rank, count: value.count, permyriad: value.permyriad } : {}),
                        time: c.now,
                    },
                }
            }
            if (sharing) ensure(rewards.length > 0, 'Empty activity share drop', ErrorCode.ActivityRewardConfNone)
            entry.claims.push(row.id)
        }
        if (sharing || [350, 110, 60].includes(event.type)) catalog.notifyOne(c, event)
        else publish(c)
        return {
            rewards: firstSouls ? cultivationRewardCards(tables, rewards, firstSouls) : rewards,
            src: rewardSource(tables, 'activityReward'),
        }
    }
    catalog.claimRewards = claimRewards
    on('ActivityRewardAppShare', (c, r) => claimRewards(c, { activity_id: r.u32 }, true))
    on('ActivityReward', (c, r) => {
        const result = claimRewards(c, r)
        if (catalog.rows.find((row) => row.id === r.activity_id)?.type === 100)
            c.pushBefore('CSProtoRepeatEventTaskModify', repeatTaskSnapshot(tables, c.state, catalog, c.now))
        return result
    })
    on('ActivitySubmitItem', (c, r) => {
        return { rewards: submitActivityItems(c, catalog, r, grant), src: rewardSource(tables, 'activityReward') }
    })
    on('GetNDayReward', (c, r) => {
        const snapshot = catalog.nday(c.state, c.now, undefined, { forClaim: true })
        ensure(snapshot, 'Seven-day activity is locked', ErrorCode.ActivityNotOpen)
        const row = catalog.rows.find((x) => x.type === 70),
            entry = catalog.entry(c.state, row.id)
        const rewards = []
        if (r.reward_type === 0) {
            // Current client ReqNDayReward encodes the target's GROUP DAY, not its ID.
            const { targets, byDay } = catalog.ndayModel(row),
                day = byDay.get(r.reward_param)
            ensure(day?.length, 'Unknown seven-day group day', ErrorCode.ActivityRewardParamError)
            ensure(r.reward_param <= snapshot.unlock_day, 'Seven-day group is locked', ErrorCode.ActivityEntryTimeLimit)
            const claimed = []
            for (const index of day) {
                const wire = snapshot.target_infos[index]
                if (wire.state !== 1) continue
                rewards.push(...grant(c, parseRewards(targets[index].reward)))
                claimed.push(wire.id)
                wire.state = 2
            }
            if (claimed.length) {
                entry.nday_claims = [...entry.nday_claims, ...claimed]
            }
        } else {
            ensure(r.reward_type === 1, 'Unknown seven-day reward type', ErrorCode.ActivityRewardParamError)
            const reward = activityTables.find('seven_day_target_reward', r.reward_param)
            ensure(reward, 'Unknown seven-day total reward', ErrorCode.ActivityRewardIdInvalid)
            if (!entry.nday_totals.includes(reward.id)) {
                ensure(
                    snapshot.total_count >= reward.count,
                    'Seven-day total requirement not reached',
                    ErrorCode.ActivityRewardStateError,
                )
                rewards.push(...grant(c, parseRewards(reward.reward)))
                entry.nday_totals = [...entry.nday_totals, reward.id]
                snapshot.total_infos.find((x) => x.id === reward.id).state = 2
            }
        }
        // OnSocket_10772 updates the page and red dots directly. Reuse the
        // snapshot evaluated for admission unless a calendar refresh is due.
        if (catalog.due(c.state, c.now)) publish(c)
        else if (!catalog.rewardCardClosed(c.state, row.id)) {
            delete c.state.activitySyncSignature
            c.pushBefore('SCProtoNDayInfoSync', snapshot)
        }
        return { rewards, src: rewardSource(tables, 'activityReward') }
    })
    return catalog
}
