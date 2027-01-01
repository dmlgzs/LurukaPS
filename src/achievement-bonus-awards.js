import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ownedResourceCount } from './item-acquisition.js'
import { grantRewards, parseRewards } from './rewards.js'

// rewardPlus is a 1.1 column. The client shows it with the ordinary reward.
const catalogues = new WeakMap()
function bonuses(tables) {
    if (!catalogues.has(tables)) {
        const rows = tables.get('achievement_award').filter((row) => row.rewardPlus)
        catalogues.set(tables, rows.length ? rows : null)
    }
    return catalogues.get(tables)
}
const received = (state) => readDraftField(state, 'achievementBonusAwards') ?? []
export const bonusRewards = (row) => parseRewards(row.rewardPlus)
export function recordBonusAward(state, row) {
    if (row.rewardPlus) state.achievementBonusAwards = [...new Set([...received(state), row.id])]
}

// LOCAL: a tier claimed before the column existed still owes its bonus.
function owed(tables, state) {
    const rows = bonuses(tables)
    if (!rows) return []
    const last = readDraftField(state, 'achievements')?.lastAwardPoint ?? 0,
        done = received(state)
    return rows.filter((row) => row.achiPoint <= last && !done.includes(row.id))
}
export const bonusAwardsDue = (tables, state) => owed(tables, state).length > 0

// An imported account may have opened the gift already.
function owns(tables, state, { itemtype, itemid }) {
    if (itemtype !== 3) return false
    if (ownedResourceCount(state, 3, itemid)) return true
    const buildings = new Set(
        parseRewards(tables.find('common_item', itemid)?.giftBagReward)
            .filter((item) => item.itemtype === 13)
            .map((item) => item.itemid),
    )
    return (readDraftField(readDraftBranch(state, 'home'), 'inventory') ?? []).some(
        (row) => buildings.has(row.build_id) && row.total_num > 0,
    )
}
export function grantOwedBonusAwards(c) {
    let granted = false
    for (const row of owed(c.tables, c.state)) {
        const rewards = bonusRewards(row)
        if (!rewards.some((item) => owns(c.tables, c.state, item)))
            granted = grantRewards(c.tables, c.state, rewards).length > 0 || granted
        recordBonusAward(c.state, row)
    }
    if (granted) c.push('CSProtoSyncPlayerData', { sbag_infos: c.state.player.sbag_infos })
}
