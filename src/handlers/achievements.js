import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { achievementCatalogue, achievementLedger, observeAchievements, notifyAchievements } from '../achievements.js'
import { grantRewards, parseRewards } from '../rewards.js'
import { rewardSource } from '../reward-source.js'
import { readDraftField, sealProgressRows, writableRows } from '../dirty-rows.js'
import { claimAchievementPointReward } from '../achievement-point-rewards.js'

export function registerAchievements(on) {
    on('GetAchievementPointReward', claimAchievementPointReward)
    on('AchievementReward', (c, r) => {
        const model = achievementCatalogue(c.tables),
            row = model.byId.get(r.u32)
        ensure(row, 'Unknown achievement', ErrorCode.AchievementConfFail)
        ensure(
            model.rules.get(row.id).supported,
            'Achievement condition source is not implemented',
            ErrorCode.FunctionClosed,
        )
        // Every request ends by observing whatever changed, this one included.
        // Only the claimed achievement has to be up to date before that.
        const newlyFinished = [],
            changed = observeAchievements(c.tables, c.state, c.now, new Set([row.id]), undefined, newlyFinished)
        const ledger = achievementLedger(c.state),
            previous = readDraftField(ledger, 'entries'),
            saved = previous[row.id]
        ensure(saved?.finishTime > 0, 'Achievement is still running', ErrorCode.AchievementIsRunning)
        if (saved.claimed) {
            if (changed.length) notifyAchievements(c, changed, false, newlyFinished)
            return { rewards: [] }
        }
        const rewards = grantRewards(c.tables, c.state, parseRewards(row.reward))
        // The row may be shared, or sealed because it was finished just now.
        const entries = writableRows(ledger, 'entries')
        entries[row.id] = { ...saved, claimed: true }
        sealProgressRows(previous, entries, [row.id])
        notifyAchievements(c, [...changed, row.id], false, newlyFinished)
        return { rewards, src: rewardSource(c.tables, 'achievementReward') }
    })
}
