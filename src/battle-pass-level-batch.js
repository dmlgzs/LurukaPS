import { requireBattlePass, publishBattlePassRewards, isStoredBattlePassSoulGift } from './battle-pass.js'
import { grantRewards, parseRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
export function claimAllBattlePassLevels(c) {
    const { season, ledger } = requireBattlePass(c),
        selected = []
    for (const row of season.rewards) {
        if (row.level > ledger.level) break
        if (!ledger.free.includes(row.level)) selected.push({ row, paid: false })
        if (
            ledger.pay_state > 0 &&
            !ledger.is_refund &&
            (!row.soulessenceMark || isStoredBattlePassSoulGift(c.tables, row)) &&
            !ledger.paid.includes(row.level)
        )
            selected.push({ row, paid: true })
    }
    const rewards = grantRewards(
        c.tables,
        c.state,
        selected.flatMap(({ row, paid }) => parseRewards(paid ? row.advancedReward : row.commonReward)),
    )
    for (const { row, paid } of selected) (paid ? ledger.paid : ledger.free).push(row.level)
    ledger.free.sort((a, b) => a - b)
    ledger.paid.sort((a, b) => a - b)
    publishBattlePassRewards(c, ledger)
    if (!rewards.length) return { rewards }
    // LOCAL: reuse the single-claim source only for a homogeneous batch.
    // TODO: confirm the mixed source. Keep logging and delivering until then.
    const paid = selected[0].paid
    const operation = selected.some((entry) => entry.paid !== paid)
        ? 'battlePassAllLevels'
        : paid
          ? 'battlePassPaidLevel'
          : 'battlePassFreeLevel'
    return { rewards, src: rewardSource(c.tables, operation) }
}
