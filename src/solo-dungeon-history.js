import policy from '../configs/solo-dungeon-history-policy.json' with { type: 'json' }
import { campaignEpochMillis, campaignFinishMillis, campaignElapsedMillis } from './solo-campaign-time.js'

function validTime(row) {
    return (
        Number.isInteger(row?.stars) &&
        row.stars >= 0 &&
        row.stars <= 3 &&
        Number.isSafeInteger(row.start) &&
        row.start > 0 &&
        Number.isSafeInteger(row.end) &&
        Number.isSafeInteger(row.elapsed) &&
        row.elapsed >= 0 &&
        row.elapsed <= row.end - row.start
    )
}

// LOCAL: rank the stars of one victory, never the union of paid star bits.
// Recovery and multiplayer may update that union but cannot replace a solo time.
export function soloTimeFields(old, run, mask, freshSolo) {
    const best = old?.bestSoloTime
    const retained = best ? { bestSoloTime: best } : {}
    if (!freshSolo || policy.selection !== 'most-stars-then-fastest') return retained
    const next = {
        stars: (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1),
        start: campaignEpochMillis(run),
        end: campaignFinishMillis(run),
        elapsed: campaignElapsedMillis(run),
    }
    if (
        !validTime(next) ||
        (validTime(best) && (best.stars > next.stars || (best.stars === next.stars && best.elapsed <= next.elapsed)))
    )
        return retained
    return { bestSoloTime: next }
}

// 9512 is keyed by dungeon ID and replaces the client's entire historical
// record. Never mix in 9513's current phase, player count or opened chest.
export function soloDungeonHistory(dungeonId, stageId, sceneId, record, enableEnd) {
    const opening = enableEnd ? { enable_end_time: enableEnd } : {}
    if (!record)
        return enableEnd
            ? { dungeon_id: dungeonId, ...opening, status: 0, star: 0, score: 0, clearance_time: '0' }
            : undefined
    const best = validTime(record.bestSoloTime) ? record.bestSoloTime : null
    return {
        dungeon_id: dungeonId,
        stage_id: stageId,
        dungeon_scene_id: sceneId,
        status: 4,
        star: record.material_star ?? record.achieved_mask ?? record.star,
        score: record.score ?? 0,
        ...(best ? { start_time: String(best.start), end_time: String(best.end) } : {}),
        clearance_time: best ? String(best.elapsed) : (record.clearance_time ?? '0'),
        ...opening,
    }
}
