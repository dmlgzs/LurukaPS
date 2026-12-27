// 9512 is keyed by dungeon ID and replaces the client's entire historical
// record. Never mix in 9513's current phase, player count or opened chest.
export function soloDungeonHistory(dungeonId, stageId, sceneId, record, enableEnd) {
    const opening = enableEnd ? { enable_end_time: enableEnd } : {}
    if (!record)
        return enableEnd
            ? { dungeon_id: dungeonId, ...opening, status: 0, star: 0, score: 0, clearance_time: '0' }
            : undefined
    return {
        dungeon_id: dungeonId,
        stage_id: stageId,
        dungeon_scene_id: sceneId,
        status: 4,
        star: record.material_star ?? record.achieved_mask ?? record.star,
        score: record.score ?? 0,
        clearance_time: record.clearance_time ?? '0',
        ...opening,
    }
}
