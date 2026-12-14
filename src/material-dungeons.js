import { markAchievementSource } from './dirty-rows.js'
import { materialClearCatalogue, materialClearFacts, materialClearRevision } from './material-clear-progress.js'
import { recordBattlePassMaterialClear } from './battle-pass-tasks.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { grantRewards } from './rewards.js'
import { rewardSource } from './reward-source.js'

export function materialDungeonSnapshot(state) {
    return { infos: Object.values(state.materialDungeonRecords ?? {}) }
}

export function materialCampaignSnapshot(tables, state) {
    return materialClearFacts(tables, state)
        .filter((row) => row.count > 0)
        .map((row) => {
            const star = state.materialDungeonRecords[row.id].material_star
            ensure(Number.isInteger(star) && star >= 0 && star <= 7, 'Invalid material star mask', ErrorCode.GameConfig)
            return { dungeon_id: row.dungeonId, stage_id: row.id, star, status: 4 }
        })
}

export function materialDungeonUnlocked(rule, state) {
    return String(rule || '')
        .split('|')
        .filter(Boolean)
        .every((token) => {
            const parts = token.split('#').map(Number),
                [kind, id, target] = parts
            ensure(
                parts.every(Number.isSafeInteger) && id > 0,
                'Invalid material unlock configuration',
                ErrorCode.GameConfig,
            )
            if (kind === 2004) {
                ensure(parts.length === 2, 'Invalid material level condition', ErrorCode.GameConfig)
                return state.player.basic_info.lv >= id
            }
            if (kind === 12045) {
                ensure(parts.length === 3 && target > 0, 'Invalid material task-node condition', ErrorCode.GameConfig)
                return taskNodeFinishedCurrentAttempt(state, id, target)
            }
            ensure(kind === 13112, 'Material unlock condition is not implemented', ErrorCode.FunctionClosed)
            ensure(parts.length === 3 && target > 0, 'Invalid material clear condition', ErrorCode.GameConfig)
            const record = state.materialDungeonRecords?.[id]
            if (!record?.success_count) return false
            ensure(
                Number.isInteger(record.material_star) &&
                    record.material_star >= 0 &&
                    record.material_star <= 0xffffffff,
                'Invalid saved material star mask',
                ErrorCode.GameConfig,
            )
            if (target === 1) return true // Current MaterialStarFinishCond accepts an existing zero-star clear.
            let mask = record.material_star ?? 0,
                count = 0
            while (mask) {
                count += mask & 1
                mask >>>= 1
            }
            return count >= target
        })
}

function materialStarRewards(tables, state, material, mask) {
    const ids = String(material.challengeReward ?? '')
            .split('|')
            .map(Number),
        source = tables.get('drop')
    ensure(
        ids.length === 3 && ids.every((id) => Number.isSafeInteger(id) && id > 0),
        'Malformed material star reward configuration',
        ErrorCode.GameConfig,
    )
    return ids.flatMap((id, index) => {
        if (!((mask >>> index) & 1)) return []
        const rows = source.filter((row) => row.dropId === id),
            row = rows[0]
        ensure(rows.length > 0, 'Material star reward drop is missing', ErrorCode.GameConfig)
        ensure(rows.length === 1, 'Material star reward drop model is not implemented', ErrorCode.FunctionClosed)
        ensure(
            [row.itemId, row.minValue, row.maxValue, row.weight, row.dropGroupId].every(
                (n) => Number.isSafeInteger(n) && n > 0,
            ) && row.minValue <= row.maxValue,
            'Malformed material star reward drop',
            ErrorCode.GameConfig,
        )
        // Current material challenge pools are fixed bag items or gold. These
        // branches use the existing private combat draft, not pet/home roots.
        ensure(
            (row.type === 3 || (row.type === 10 && row.itemId === 2)) &&
                row.minValue === row.maxValue &&
                !row.param &&
                row.tacticsGroup === 0 &&
                row.tacticsWeight === 0,
            'Material star reward drop model is not implemented',
            ErrorCode.FunctionClosed,
        )
        return [
            {
                star: index + 1,
                rewards: {
                    rewards: grantRewards(tables, state, [
                        { itemtype: row.type, itemid: row.itemId, itemnum: row.minValue },
                    ]),
                    src: rewardSource(tables, 'materialStarReward'),
                },
            },
        ]
    })
}

export function recordMaterialVictory(tables, state, run, mask, now, freshMaterialVictory = false) {
    materialClearFacts(tables, state)
    const material = tables.find('dungeon_material', run.entrust_id)
    ensure(
        material?.dungeonId === run.dungeon_id,
        'Material dungeon configuration unavailable',
        ErrorCode.DungeonConfNotExist,
    )
    // A battle request can use a narrow deferred draft. Copy this small record
    // map only on a clear, never mutate a shared map on the per-hit path.
    markAchievementSource(state, 'material-clears')
    const records = (state.materialDungeonRecords = { ...state.materialDungeonRecords }),
        old = records[material.id]
    const count = (old?.success_count ?? 0) + 1
    ensure(Number.isSafeInteger(count) && count <= 0xffffffff, 'Material clear count overflow', ErrorCode.GameConfig)
    records[material.id] = {
        material_id: material.id,
        material_star: (old?.material_star ?? 0) | mask,
        success_time: String(run.end_time),
        difficulty_id: material.diff,
        success_count: count,
    }
    const earned = mask & ~(old?.material_star ?? 0)
    if (freshMaterialVictory && earned) run.material_star_rewards = materialStarRewards(tables, state, material, earned)
    const revision = materialClearRevision(state) + 1
    ensure(revision <= 0xffffffff, 'Material clear revision overflow', ErrorCode.GameConfig)
    state.materialClearRevision = revision
    // Recovery can preserve lifetime records, but only a fresh actual clear
    // belongs to the current task period. Missing legacy receipts do not count.
    if (freshMaterialVictory && now === run.end_time) {
        const tuple = materialClearCatalogue(tables).rows.get(material.id)
        recordBattlePassMaterialClear(tables, state, tuple, now)
    }
}
