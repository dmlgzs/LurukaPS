const validId = (id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff

// Match PlayableStore's receive order. A claim notification neither grants
// items during import nor establishes a finish by itself.
export function capturedPlayables(tables, login, uid, at) {
    const info = login.find((row) => row.name === 'CSProtoWorldMapInfoSync')?.data
    if (info?.creator_id && info.creator_id !== uid) return
    let map_id = info?.map_id
    if (!map_id) {
        const scene = login.find((row) => row.name === 'CSProtoWorldMapSync' && row.data.cmd === 256)?.data
        const map = scene?.map_info
        if (
            scene?.creator_id !== uid ||
            scene.player_id !== uid ||
            !map?.players?.some((p) => p.player_id === uid) ||
            (map.creator_id && map.creator_id !== uid) ||
            (map.map_id && map.map_id !== scene.map_id) ||
            tables.find('world_city', scene.map_id)?.type !== 1
        )
            return
        map_id = scene.map_id
    }
    let playableFinishes = {},
        playableStageClaims = {}
    const playableScoreClaims = {}
    for (const { name, data } of login) {
        if (name === 'CSProtoPlayableRewardNotify') {
            if (!validId(data.play_id)) continue
            const row = playableFinishes[data.play_id],
                mask = Number(data.reward_info)
            if (row && Number.isInteger(mask) && mask > 0 && mask <= 0xffffffff)
                row.reward_info = (row.reward_info | mask) >>> 0
            continue
        }
        if (name !== 'CSProtoPlayableSync') continue
        if (data.all_sync) {
            playableFinishes = {}
            playableStageClaims = {}
        }
        for (const { play_id, score, reward_info } of data.finish ?? []) {
            if (!validId(play_id)) continue
            const saved = (playableFinishes[play_id] ??= {
                play_id,
                map_id,
                score: 0,
                reward_info: playableScoreClaims[play_id] ?? 0,
                finished_at: at,
            })
            if (score !== undefined) saved.score = score
            if (reward_info !== undefined) saved.reward_info = (reward_info | (playableScoreClaims[play_id] ?? 0)) >>> 0
        }
        for (const { play_id, flag } of data.step_flags ?? [])
            if (validId(play_id)) playableStageClaims[play_id] = { map_id, flag }
        for (const id of data.del_finish_plays ?? []) {
            if (!validId(id)) continue
            const bits = playableFinishes[id]?.reward_info
            if (bits) playableScoreClaims[id] = ((playableScoreClaims[id] ?? 0) | bits) >>> 0
            delete playableFinishes[id]
        }
    }
    return {
        playableFinishes,
        playableStageClaims,
        ...(Object.keys(playableScoreClaims).length ? { playableScoreClaims } : {}),
    }
}
