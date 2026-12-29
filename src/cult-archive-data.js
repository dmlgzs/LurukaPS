import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff

// GetMaxSaveNum (0600579a) reads maxArchiveCount for the current system.
export function archiveSlotLimit(config) {
    ensure(
        uint(config.maxArchiveCount) && config.maxArchiveCount > 0,
        'Invalid cultivation archive capacity',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    return config.maxArchiveCount
}

export function skillSnapshot(tables, systemId, g) {
    const tree = g.skill_tree_data ?? { chains: [], unlocked_nodes: [] },
        nodes = new Map(
            tables
                .get('game_events_cul_skill_tree')
                .filter((x) => x.systemId === systemId)
                .map((x) => [x.skillnode, x]),
        )
    ensure(
        Array.isArray(tree.chains) &&
            Array.isArray(tree.unlocked_nodes) &&
            new Set(tree.unlocked_nodes).size === tree.unlocked_nodes.length &&
            tree.unlocked_nodes.every((id) => uint(id) && nodes.has(id)) &&
            tree.chains.every(
                (c) =>
                    uint(c.head_node_id) &&
                    nodes.has(c.head_node_id) &&
                    uint(c.cur_node_id) &&
                    (c.cur_node_id === 0 || nodes.has(c.cur_node_id)),
            ),
        'Invalid completed cultivation skill tree',
        ErrorCode.GameConfig,
    )
    return structuredClone(tree)
}

export function requireArchiveRating(system, systemId, score) {
    const config = system.config(systemId)
    const ranks = system.tables.get('game_events_cul_finalrecord').filter((x) => x.activityid === systemId)
    ensure(
        Number.isSafeInteger(config.endless) &&
            config.endless > 0 &&
            ranks.some((x) => x.rating === config.endless) &&
            ranks.every((x) => uint(x.rating) && uint(x.needScore)),
        'Cultivation archive rating configuration invalid',
        ErrorCode.ActivityInvalidGrowUpConf,
    )
    const rating = Math.max(0, ...ranks.filter((x) => BigInt(score) >= BigInt(x.needScore)).map((x) => x.rating))
    ensure(
        rating >= config.endless,
        'Cultivation final score is below archive threshold',
        ErrorCode.ActivityTotalScoreLess,
    )
}
