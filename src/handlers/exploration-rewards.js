import { ErrorCode } from '../error-codes.js'
import { rewardSource } from '../reward-source.js'
import { ensure } from './common.js'
import { readDraftField } from '../dirty-rows.js'
import { grantRewards, parseRewards } from '../rewards.js'

export function registerExplorationRewards(on) {
    on('WorldMapExploreReward', (c, r) => {
        const rows = c.tables.get('explore_map_reward').filter((x) => x.mapId === r.u32)
        ensure(c.tables.find('world_city', r.u32), 'Unknown exploration map', ErrorCode.GameConfig)
        ensure(rows.length, 'Exploration rewards configuration unavailable', ErrorCode.GameConfig)
        const exploration = readDraftField(c.state, 'exploration')
        const entry = exploration?.map_info?.find((x) => x.map_id === r.u32)
        ensure(entry, 'Exploration progress unavailable', ErrorCode.ExplorationMapIdInvilid)
        const claimed = entry.rewards ?? []
        ensure(
            Number.isInteger(entry.lv) &&
                entry.lv >= 0 &&
                Array.isArray(claimed) &&
                claimed.every((id) => Number.isInteger(id) && id > 0),
            'Invalid exploration progress',
            ErrorCode.GameConfig,
        )
        ensure(
            rows.every(
                (row) =>
                    Number.isInteger(row.id) &&
                    row.id > 0 &&
                    Number.isInteger(row.exploreLevel) &&
                    row.exploreLevel > 0,
            ) && new Set(rows.map((row) => row.id)).size === rows.length,
            'Invalid exploration reward tiers',
            ErrorCode.GameConfig,
        )
        // WorldExploreStore passes only a map ID: claim every achieved tier.
        const fresh = rows.filter((x) => x.exploreLevel <= entry.lv && !claimed.includes(x.id))
        // The dispatcher already sends the actual currency, bag, soul and
        // collection changes before 9124. Don't project the full roster here.
        const rewards = fresh.length
            ? grantRewards(
                  c.tables,
                  c.state,
                  fresh.flatMap((x) => parseRewards(x.reward)),
              )
            : []
        let result = entry
        if (fresh.length) {
            result = { ...entry, rewards: [...claimed, ...fresh.map((r) => r.id)] }
            c.state.exploration = {
                ...exploration,
                map_info: exploration.map_info.map((m) => (m === entry ? result : m)),
            }
        }
        c.pushBefore('CSProtoWorldExplorationSync', { map_info: [result], mission_info: [], login: false })
        return { rewards, ...(rewards.length ? { src: rewardSource(c.tables, 'explorationReward') } : {}) }
    })
}
