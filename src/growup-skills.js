import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const models = new WeakMap()
const uint = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff

export function growupSkillNodes(system, id) {
    let bySystem = models.get(system.tables)
    if (!bySystem) models.set(system.tables, (bySystem = new Map()))
    if (!bySystem.has(id)) {
        const rows = system.tables.get('game_events_cul_skill_tree').filter((row) => row.systemId === id)
        ensure(
            rows.length > 0 &&
                new Set(rows.map((row) => row.skillnode)).size === rows.length &&
                rows.every((row) => uint(row.skillnode) && Number.isSafeInteger(row.pos) && row.pos > 0),
            'Invalid cultivation ability definitions',
            ErrorCode.GameConfig,
        )
        bySystem.set(id, rows)
    }
    return bySystem.get(id)
}

// Current SkillTreeData.Refresh latches unlocked skills; a later attribute
// reduction does not revoke them. Only current definitions supply effects.
export function effectiveGrowupSkills(system, g, id) {
    const tree = g.skill_tree_data ?? { chains: [], unlocked_nodes: [] },
        rows = growupSkillNodes(system, id)
    ensure(
        Array.isArray(tree.chains) &&
            Array.isArray(tree.unlocked_nodes) &&
            tree.unlocked_nodes.every(uint) &&
            new Set(tree.unlocked_nodes).size === tree.unlocked_nodes.length,
        'Invalid cultivation ability progress',
        ErrorCode.GameConfig,
    )
    const unlocked = new Set(tree.unlocked_nodes)
    for (const row of rows) {
        if (unlocked.has(row.skillnode)) continue
        if (row.preNode && !unlocked.has(row.preNode)) continue
        if (row.unlockcondition && !system.condition(row.unlockcondition, g)) continue
        if (system.condition(row.condition, g)) unlocked.add(row.skillnode)
    }
    return {
        tree: { chains: structuredClone(tree.chains), unlocked_nodes: [...unlocked] },
        nodes: rows.filter((row) => unlocked.has(row.skillnode)),
    }
}

export function refreshGrowupSkills(system, g, id) {
    if (!g.cur_starting_id) return
    const { tree } = effectiveGrowupSkills(system, g, id)
    if (!g.skill_tree_data || tree.unlocked_nodes.length !== g.skill_tree_data.unlocked_nodes.length)
        g.skill_tree_data = tree
}
