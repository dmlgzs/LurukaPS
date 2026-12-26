import { combatEntityView } from './combat-enemy-lifecycle.js'
import { petFavorConstant } from './pet-favor.js'
import { grantBattleProgress } from './battle-actor-progress.js'
import { rewardSource } from './reward-source.js'
import { displayRewardItem } from './reward-display.js'

// 10729 reports each kill even at the daily cap. Currency 5 is presentation
// metadata here. The actual gain is carried by individual 6517 records.
export function settleDungeonPetFavor(c, deaths, objectIds, { trial = false } = {}) {
    const { state, tables } = c
    if (state.sharedTeamRun || state.combat?.map_id !== state.world.map_id) return
    let amount = 0,
        reward
    for (const id of deaths) {
        const actor = combatEntityView(state.combat, id)
        if (!actor || actor.hp !== 0 || actor.captured || actor.npc_duel || !objectIds.includes(actor.object_id))
            continue
        const pack = tables.find('enemy_pack', actor.pack_id)
        if (!pack || pack.ECampType === 2 || pack.specialCreateType === 1) continue
        if (!reward) {
            const itemnum = petFavorConstant(tables, 'BATTLE_DROP_PET_FAVORABILITY')
            if (!itemnum) return
            const item = displayRewardItem(tables, { itemtype: 10, itemid: 5, itemnum })
            reward = { src: rewardSource(tables, 'dungeonPetFavor'), rewards: [item] }
        }
        c.push('CSProtoFightReward', { obj_id: id, reason: 0, rewards: reward })
        amount += reward.rewards[0].itemnum
    }
    if (!amount || trial) return
    grantBattleProgress(c, { petFavor: amount })
}
