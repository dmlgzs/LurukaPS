// ModuleActivityCrossIndustry uses eventShareDrop as the reward row ID.
// The share panel reads a separate flag for that same receipt.
export function appShareRewardId(row) {
    if (row.type !== 140 || row.eventShare !== 1) return
    const id = row.eventShareDrop
    if (Number.isSafeInteger(id) && id > 0) return id
}

export function capturedActivityClaims(config, row, previous) {
    const claims = (row.rewards ?? []).filter((reward) => reward.state === 2).map((reward) => reward.id)
    const share = appShareRewardId(config)
    if (share && !claims.includes(share) && (row.app_share_reward_fetched === 1 || previous?.claims?.includes(share)))
        claims.push(share)
    return claims
}
