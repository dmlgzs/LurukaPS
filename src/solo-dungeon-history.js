import policy from '../configs/solo-dungeon-history-policy.json' with { type: 'json' }
import { campaignEpochMillis, campaignFinishMillis, campaignElapsedMillis } from './solo-campaign-time.js'

function validInterval(row) {
    return (
        Number.isSafeInteger(row?.start) &&
        row.start > 0 &&
        Number.isSafeInteger(row.end) &&
        Number.isSafeInteger(row.elapsed) &&
        row.elapsed >= 0 &&
        row.elapsed <= row.end - row.start
    )
}

function validTime(row) {
    return Number.isInteger(row?.stars) && row.stars >= 0 && row.stars <= 3 && validInterval(row)
}

// 9512 does not identify the star count of the actual timed run. Keep
// the observed display fields separate from local bests and reward receipts.
export function capturedHistoryFields(row) {
    if (row?.status !== 4) return {}
    const interval = { start: Number(row.start_time), end: Number(row.end_time), elapsed: Number(row.clearance_time) }
    const score = row.score
    return {
        ...(validInterval(interval) ? { capturedTime: interval } : {}),
        ...(Number.isSafeInteger(score) && score > 0 && score <= 0xffffffff ? { capturedScore: score } : {}),
    }
}

// Both durations must use the same unit. Compare one victory at a time,
// never a cumulative star mask or a score from a different run.
export function improvesSoloTime(stars, elapsed, oldStars, oldElapsed) {
    return (
        policy.selection === 'most-stars-then-fastest' &&
        (oldStars === undefined || stars > oldStars || (stars === oldStars && elapsed < oldElapsed))
    )
}

// LOCAL: rank the stars of one victory, never the union of paid star bits.
// Recovery and multiplayer may update that union but cannot replace a solo time.
export function soloTimeFields(old, run, mask, freshSolo) {
    const best = old?.bestSoloTime
    const retained = best ? { bestSoloTime: best } : {}
    if (old?.capturedTime) retained.capturedTime = old.capturedTime
    if (old?.capturedScore) retained.capturedScore = old.capturedScore
    if (!freshSolo) return retained
    const next = {
        stars: (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1),
        start: campaignEpochMillis(run),
        end: campaignFinishMillis(run),
        elapsed: campaignElapsedMillis(run),
    }
    const previous = validTime(best) ? best : undefined
    if (!validTime(next) || !improvesSoloTime(next.stars, next.elapsed, previous?.stars, previous?.elapsed))
        return retained
    return { ...retained, bestSoloTime: next }
}

export const validInstanceUint64 = (value) =>
    typeof value === 'string' && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= 0xffffffffffffffffn

// 9001 success_time is a duration in seconds. Never derive it from the
// identically named 9516 timestamp. As with 9512, imported display fields
// are separate from timed local runs and are never used to grant rewards.
export function commissionSeconds(record) {
    if (validTime(record?.bestSoloTime)) return String(Math.floor(record.bestSoloTime.elapsed / 1000))
    const saved = record?.capturedSeconds
    if (validInstanceUint64(saved)) return saved
}

// 9512 is keyed by dungeon ID and replaces the client's entire historical
// record. Never mix in 9513's current phase, player count or opened chest.
export function soloDungeonHistory(dungeonId, stageId, sceneId, record, enableEnd) {
    const opening = enableEnd ? { enable_end_time: enableEnd } : {}
    if (!record)
        return enableEnd
            ? { dungeon_id: dungeonId, ...opening, status: 0, star: 0, score: 0, clearance_time: '0' }
            : undefined
    const best = validTime(record.bestSoloTime)
        ? record.bestSoloTime
        : validInterval(record.capturedTime)
          ? record.capturedTime
          : null
    return {
        dungeon_id: dungeonId,
        stage_id: stageId,
        dungeon_scene_id: sceneId,
        status: 4,
        star: record.material_star ?? record.achieved_mask ?? record.star,
        score: Math.max(record.score ?? 0, record.capturedScore ?? 0),
        ...(best ? { start_time: String(best.start), end_time: String(best.end) } : {}),
        clearance_time: best ? String(best.elapsed) : (record.clearance_time ?? '0'),
        ...opening,
    }
}
