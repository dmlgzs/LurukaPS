import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { heroWithExperience } from './battle-actor-progress.js'
import { grantRewards } from './rewards.js'
import { activeDungeonChestRewardMultiplier, scaleDungeonChestRewards } from './world-collection-multiplier-settings.js'

const positive = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff

function staminaExperience(tables, costs, title) {
    const constants = tables.get('game').filter((row) => row.title === title)
    ensure(
        constants.length === 1 && constants[0].type === 'int' && /^[1-9]\d*$/.test(constants[0].value),
        'Stamina experience rule is unavailable',
        ErrorCode.GameConfig,
    )
    const rate = Number(constants[0].value)
    const stamina = costs
        .filter((row) => row.itemtype === 10 && row.itemid === 3)
        .reduce((n, row) => n + row.itemnum, 0)
    const amount = rate * stamina
    ensure(
        positive(rate) && positive(stamina) && positive(amount) && amount <= 0x7fffffff,
        'Invalid stamina experience amount',
        ErrorCode.GameConfig,
    )
    return amount
}

// Current commission/material rewardShow explicitly guarantees currency10.
// Its other preview tokens may be ranges/sentinels, not grantRewards syntax.
// Read the fixed XP quote and cross-check the configured nominal cost rule.
// The caller separately applies first-free billing; free rewards keep this XP.
export function staminaChestExperience(tables, preview, costs, shares) {
    ensure(
        typeof preview === 'string' && Array.isArray(costs) && costs.length > 0 && positive(shares),
        'Invalid stamina chest experience context',
        ErrorCode.GameConfig,
    )
    ensure(
        costs.every((row) => row && positive(row.itemtype) && positive(row.itemid) && positive(row.itemnum)),
        'Invalid stamina chest experience costs',
        ErrorCode.GameConfig,
    )
    const experience = preview
        .split('|')
        .map((token) => token.split('#').map(Number))
        .filter(([type, id]) => type === 10 && id === 10)
    ensure(
        experience.length === 1 && experience[0].length === 3 && positive(experience[0][2]),
        'Fixed stamina chest experience preview is unavailable',
        ErrorCode.GameConfig,
    )
    const amount = experience[0][2] * shares
    ensure(
        amount === staminaExperience(tables, costs, 'STAMINA_EXP'),
        'Stamina chest experience preview and paid cost disagree',
        ErrorCode.GameConfig,
    )
    return { itemtype: 10, itemid: 10, itemnum: amount }
}

// The claim caller validates the entry roster for favor and owns the receipt.
// All permanent entry heroes earn XP, including those with favor disabled.
export function grantStaminaChest(c, rewards, costs, personalFavor, playerXp) {
    const { tables, state } = c,
        run = state.entrust.run
    ensure(
        !rewards.some((r) => r.itemtype === 10 && [10, 11].includes(r.itemid)),
        'Stamina experience is also present in the drop pool',
        ErrorCode.GameConfig,
    )
    const chestMultiplier = activeDungeonChestRewardMultiplier()
    rewards = scaleDungeonChestRewards(rewards, chestMultiplier)
    if (!playerXp && !state.sharedTeamRun)
        playerXp = { itemtype: 10, itemid: 10, itemnum: staminaExperience(tables, costs, 'STAMINA_EXP') }
    if (playerXp) rewards.push(scaleDungeonChestRewards([playerXp], chestMultiplier)[0])
    const granted = grantRewards(tables, state, rewards, 0, { personalFavor })
    if (state.sharedTeamRun) return granted
    ensure(
        personalFavor?.scope === 'dungeon-entry' && personalFavor.instanceId === run.instance_id,
        'Stamina experience requires the verified entry roster',
        ErrorCode.GameConfig,
    )
    const amount = scaleDungeonChestRewards(
        [{ itemtype: 10, itemid: 11, itemnum: staminaExperience(tables, costs, 'STAMINA_HEROEXP') }],
        chestMultiplier,
    )[0].itemnum
    const ids = new Set(run.favor_entry.members.filter((member) => member.owned).map((member) => member.hero_guid))
    const info = state.player.heros_info,
        actors = new Set()
    info.heros = info.heros.map((hero) => {
        if (!ids.has(hero.guid)) return hero
        const next = heroWithExperience(tables, state, hero, amount, actors)
        if (actors.has(hero.guid) && hero.pet_id && hero.pet_id !== '0') actors.add(hero.pet_id)
        return next
    })
    if (actors.size) c.battleLevelActors = actors
    // 11 is a single per-member quote in 9974, never a wallet balance.
    granted.push({ itemtype: 10, itemid: 11, itemnum: amount })
    return granted
}
