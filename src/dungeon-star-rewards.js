import { grantRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { dropRowsFor } from './world-objects.js'

export function grantDungeonStarRow(tables, state, star, items) {
    return {
        star,
        rewards: { rewards: grantRewards(tables, state, items), src: rewardSource(tables, 'dungeonOverStar') },
    }
}

// 9518 is indexed by newly earned condition bits. The per-run payload is
// consumed before the settlement snapshot, independently of 9974 and 9515.
export function grantDungeonStars(tables, state, run, config, mask) {
    if (!mask) return
    const ids = String(config.challengeReward ?? '')
            .split('|')
            .map(Number),
        source = tables.get('drop')
    ensure(
        ids.length === 3 && ids.every((id) => Number.isSafeInteger(id) && id > 0),
        'Malformed dungeon star reward configuration',
        ErrorCode.GameConfig,
    )
    run.over_star_rewards = ids.flatMap((id, index) => {
        if (!((mask >>> index) & 1)) return []
        const rows = dropRowsFor(source, id),
            row = rows[0]
        ensure(rows.length > 0, 'Dungeon star reward drop is missing', ErrorCode.GameConfig)
        ensure(rows.length === 1, 'Dungeon star reward drop model is not implemented', ErrorCode.FunctionClosed)
        ensure(
            [row.itemId, row.minValue, row.maxValue, row.weight, row.dropGroupId].every(
                (n) => Number.isSafeInteger(n) && n > 0,
            ) && row.minValue <= row.maxValue,
            'Malformed dungeon star reward drop',
            ErrorCode.GameConfig,
        )
        // Current solo challenge pools are fixed bag items, diamonds or gold. These
        // branches use the existing private combat draft, not pet/home roots.
        ensure(
            (row.type === 3 || (row.type === 10 && [1, 2].includes(row.itemId))) &&
                row.minValue === row.maxValue &&
                !row.param &&
                row.tacticsGroup === 0 &&
                row.tacticsWeight === 0 &&
                !row.tacticsValue &&
                !row.allowanceValue,
            'Dungeon star reward drop model is not implemented',
            ErrorCode.FunctionClosed,
        )
        return [
            grantDungeonStarRow(tables, state, index + 1, [
                { itemtype: row.type, itemid: row.itemId, itemnum: row.minValue },
            ]),
        ]
    })
}
