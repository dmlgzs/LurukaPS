import { markAchievementSource } from './dirty-rows.js'
import { soloDungeonHistory, soloTimeFields } from './solo-dungeon-history.js'
import { chestsFor } from './stamina-chest-rules.js'
import { materialClearCatalogue, materialClearFacts, materialClearRevision } from './material-clear-progress.js'
import { recordBattlePassMaterialClear } from './battle-pass-tasks.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { taskNodeFinishedCurrentAttempt } from './task-node-status.js'
import { grantDungeonStars } from './dungeon-star-rewards.js'

export function materialDungeonSnapshot(state) {
    return {
        // DungeonEntrustStore indexes 11600 by material ID. Difficulty is
        // part of our local classification; 9512 carries the timed history.
        infos: Object.values(state.materialDungeonRecords ?? {}).map(
            ({ material_id, material_star, success_count }) => ({
                material_id,
                material_star,
                success_count,
                difficulty_id: 0,
                success_time: '0',
            }),
        ),
    }
}

export function materialCampaignSnapshot(tables, state) {
    return materialClearFacts(tables, state)
        .filter((row) => row.count > 0)
        .map((row) => {
            const star = state.materialDungeonRecords[row.id].material_star
            ensure(Number.isInteger(star) && star >= 0 && star <= 7, 'Invalid material star mask', ErrorCode.GameConfig)
            const boxes = chestsFor(tables, 4, row.dungeonId)
            return soloDungeonHistory(
                row.dungeonId,
                row.id,
                boxes.length === 1 ? boxes[0].worldmapcityid : undefined,
                state.materialDungeonRecords[row.id],
            )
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
            // GetDungeonMaterialStarNum returns -1 only for an absent record.
            // GetDungeonMaterialPassTimes reads success_count independently.
            if (!record) return false
            ensure(
                Number.isInteger(record.material_star) && record.material_star >= 0 && record.material_star <= 7,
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

export function recordMaterialVictory(
    tables,
    state,
    run,
    mask,
    now,
    freshMaterialVictory = false,
    singlePlayer = false,
) {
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
        ...soloTimeFields(old, run, mask, freshMaterialVictory && singlePlayer),
    }
    const earned = mask & ~(old?.material_star ?? 0)
    if (freshMaterialVictory) grantDungeonStars(tables, state, run, material, earned)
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
