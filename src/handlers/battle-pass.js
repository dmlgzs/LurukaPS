import { claimAllBattlePassTasks } from '../battle-pass-task-batch.js'
import { claimBattlePassTask } from '../battle-pass-tasks.js'
import { claimBattlePassSoul } from '../battle-pass-soul.js'
import { buyBattlePassLevels } from '../battle-pass-buy-level.js'
import { claimAllBattlePassLevels } from '../battle-pass-level-batch.js'
import { claimBattlePassLevel } from '../battle-pass.js'
export function registerBattlePass(on) {
    on('BattlePassGetLevelReward', claimBattlePassLevel)
    on('BattlePassGetAllTaskReward', claimAllBattlePassTasks)
    on('BattlePassGetTaskReward', claimBattlePassTask)
    on('BattlePassSelectSoulEssence', claimBattlePassSoul)
    on('BattlePassBuyLevel', (c, r) => {
        const info = buyBattlePassLevels(c, r)
        // 18010 has the same payload but no BattlePassParser listener.
        // A retry also needs the snapshot if the first delivery was lost.
        c.pushBefore('SCProtoBattlePassLevelExpPaySync', info)
        return info
    })
    on('BattlePassGetAllLevelReward', claimAllBattlePassLevels)
}
