import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { spendCurrency } from './inventory.js'
import { prepareCrisisKeys } from './crisis-keys.js'
import { grantRewards } from './rewards.js'
import { WorldObjectCatalog } from './world-objects.js'
import {
    crisisDefinition,
    requireCrisisPolicy,
    crisisClaimReceipt,
    saveCrisisClaimReceipt,
    crisisChallengeRewards,
} from './crisis-dungeons.js'

const positive = (v) => Number.isSafeInteger(v) && v > 0 && v <= 0xffffffff
export function claimCrisisChest(c, request) {
    const policy = requireCrisisPolicy(),
        run = c.state.entrust?.run
    ensure(
        run?.kind === 'crisis' && run.map_id === c.state.world.map_id,
        'Not in the crisis chest scene',
        ErrorCode.NotInMap,
    )
    const config = crisisDefinition(c.tables, run.entrust_id),
        { chest } = config
    ensure(
        config.dungeon.id === run.dungeon_id && chest.worldmapcityid === run.map_id,
        'Saved crisis chest route does not match the current run',
        ErrorCode.GameConfig,
    )
    ensure(request.box_id === chest.id, 'Crisis stamina chest does not exist', ErrorCode.StaminaBoxNotExist)
    ensure(
        run.battle_complete === true && !run.chest_given_up,
        'Crisis chest victory is unavailable',
        ErrorCode.StaminaBoxNotExist,
    )
    ensure(
        positive(request.times) && request.times <= 4096,
        'Invalid crisis reward multiplier',
        ErrorCode.StaminaBoxTimesInvalid,
    )
    const previous = crisisClaimReceipt(c.state, run, chest.id)
    ensure(
        !previous ||
            (previous.paid_currency === config.costs[0].itemid && previous.cost_per_share === config.costs[0].itemnum),
        'Crisis chest receipt differs from its configured cost',
        ErrorCode.GameConfig,
    )
    if (previous && policy.paidClaims === 'one-paid-claim') return []
    const ready = run.chest_ready_time ?? run.end_time
    ensure(
        Number.isSafeInteger(ready) && ready >= 0 && c.now < ready + chest.time,
        'Crisis stamina chest expired',
        ErrorCode.StaminaBoxExpired,
    )
    const cost = config.costs[0].itemnum * request.times
    ensure(positive(cost), 'Crisis chest cost overflow', ErrorCode.GameConfig)
    // This is the configured411/412, not stamina3: no STAMINA_EXP quote, mutation-paid-stamina
    // source, free ordinary first-chest rule or guessed userExp is applied.
    prepareCrisisKeys(c.tables, c.state, c.now)
    spendCurrency(c.state, config.costs[0].itemid, cost)
    const drops = new WorldObjectCatalog(c.tables),
        budget = { count: 0 },
        merged = new Map()
    const add = (reward) => {
        const key = `${reward.itemtype}:${reward.itemid}`,
            old = merged.get(key)
        const itemnum = (old?.itemnum ?? 0) + reward.itemnum
        ensure(positive(itemnum), 'Crisis chest reward overflow', ErrorCode.GameConfig)
        merged.set(key, { ...reward, itemnum })
    }
    for (let i = 0; i < request.times; i++)
        for (const reward of drops.drops(chest.drop, c.randomInt, budget)) add(reward)
    if (policy.challengeRewards === 'per-paid-share')
        for (const row of crisisChallengeRewards(c.tables, config, run.star_mask ?? 0, request.times))
            for (const reward of row.rewards) add(reward)
    const rewards = grantRewards(c.tables, c.state, [...merged.values()], 0, { randomInt: c.randomInt })
    const claimCount = (previous?.claims ?? 0) + 1,
        shares = (previous?.shares ?? 0) + request.times
    ensure(positive(claimCount) && positive(shares), 'Crisis claim history overflow', ErrorCode.GameConfig)
    saveCrisisClaimReceipt(c.state, run, {
        box_id: chest.id,
        claims: claimCount,
        shares,
        paid_currency: config.costs[0].itemid,
        cost_per_share: config.costs[0].itemnum,
        paid_amount: (previous?.paid_amount ?? 0) + cost,
        last_time: c.now,
        rewards: structuredClone(rewards),
    })
    run.chest_claimed = true
    run.claim_times = shares
    run.rewards = rewards
    return rewards
}
