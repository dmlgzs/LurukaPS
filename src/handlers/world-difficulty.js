import { switchAllWorldDifficulties, switchWorldDifficulty, acknowledgeWorldDifficulty } from '../world-difficulty.js'
import { setWorldLevel } from '../world-level.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'
import { currentPlayerTransform } from '../player-transform-vitals.js'
import { ensure } from './common.js'
import { ErrorCode } from '../error-codes.js'
export function registerWorldDifficulty(on) {
    on('WorldMapSetLevel', (c, request) => {
        requirePlayerOutOfBattle(c, 1017)
        ensure(
            !currentPlayerTransform(c.tables, c.state),
            'Cannot change world level while transformed',
            ErrorCode.FailPlayerStatus,
        )
        return setWorldLevel(c, request.u32)
    })
    on('WorldDifficultySwitch', switchWorldDifficulty)
    on('WorldDifficultySwitchAll', switchAllWorldDifficulties)
    on('WorldDifficultyRedPointSet', acknowledgeWorldDifficulty)
}
