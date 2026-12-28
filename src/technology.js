import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeCondition } from './home-grid.js'
import { reconcileTechnologyPoints } from './technology-points.js'
import { editStatePath } from './borrowed-state.js'
export function technologyState(tables, state) {
    ensure(state.home, 'Home state missing', ErrorCode.GameConfig)
    if (!state.home.technology) {
        editStatePath(state, ['home']).technology = { levels: {}, spent: 0 }
        state.homeRevision = (state.homeRevision || 0) + 1
    }
    reconcileAutomaticTechnology(tables, state)
    return state.home.technology
}
const catalogs = new WeakMap()
function technologyCatalog(tables) {
    if (catalogs.has(tables)) return catalogs.get(tables)
    const categories = new Map(tables.get('home_technology_type').map((t) => [t.categroy, []])),
        byId = new Map(),
        automatic = []
    for (const tree of tables.get('home_technology_tree')) {
        const node = { tree, maxSubLevel: 0, upgrades: [] }
        categories.get(tree.category)?.push(node)
        byId.set(tree.id, node)
        if (tree.isAutoUnlock === 1) automatic.push(node)
    }
    for (const row of tables.get('home_technology')) {
        const node = byId.get(row.type)
        if (!node) continue
        node.upgrades[row.level] ??= row
        node.maxSubLevel = Math.max(node.maxSubLevel, row.level)
    }
    const catalog = { categories, automatic, byId }
    catalogs.set(tables, catalog)
    return catalog
}
export function reconcileAutomaticTechnology(tables, state) {
    let tech = state.home?.technology
    if (!tech) return false
    const { automatic } = technologyCatalog(tables)
    let changed = false,
        added
    do {
        added = false
        for (const { tree, upgrades } of automatic) {
            const row = upgrades[1]
            if (
                tech.levels[tree.id]?.level > 0 ||
                !row ||
                !technologyParents(tree, tech) ||
                !homeCondition(row.unlockCondi1, state)
            )
                continue
            tech = editStatePath(state, ['home', 'technology'])
            editStatePath(state, ['home', 'technology', 'levels'])[tree.id] = {
                level: 1,
                lastTime: 0,
                isOpened: false,
            }
            added = changed = true
        }
    } while (added)
    if (changed) state.homeRevision = (state.homeRevision || 0) + 1
    return changed
}
export function technologyPoints(tables, state) {
    technologyState(tables, state)
    return reconcileTechnologyPoints(tables, state)
}
export function technologyParents(tree, tech) {
    return String(tree.pretechnologyTypeId || '')
        .split('|')
        .filter(Boolean)
        .map(Number)
        .every((id) => (tech.levels[id]?.level || 0) > 0)
}
function technologyNode({ tree, maxSubLevel }, record) {
    return {
        subType: tree.id,
        subLevel: record?.level || 0,
        lastTime: record?.lastTime || 0,
        maxSubLevel,
        // First-open is a presentation receipt, independent of eligibility.
        // Preserve the old default for already-owned automatic nodes.
        isOpened: !!record && (record.isOpened ?? tree.isAutoUnlock === 1),
    }
}
export function technologyType(tables, state, type) {
    const nodes = technologyCatalog(tables).categories.get(type)
    ensure(nodes, 'Unknown technology category', ErrorCode.HomeNotFoundScienceInfo)
    const { levels } = technologyState(tables, state)
    return { type, list: nodes.map((node) => technologyNode(node, levels[node.tree.id])) }
}
export function requestedTechnology(tables, { type, subType }) {
    const node = technologyCatalog(tables).byId.get(subType)
    ensure(node, 'Unknown technology node', ErrorCode.HomeTechnologyConfIdNone)
    ensure(node.tree.category === type, 'Technology does not belong to category', ErrorCode.HomeNotFoundTechnology)
    return node
}
// 6205 updates the client dictionary by subType. First-open changes no
// currency, so omit the point field and leave the point-change mode off.
export function technologyFirstOpenSync(tables, state, id) {
    const node = technologyCatalog(tables).byId.get(id)
    const record = state.home.technology.levels[id]
    return { info: { list: [{ type: node.tree.category, list: [technologyNode(node, record)] }] } }
}
export function technologyPayload(tables, state) {
    const points = technologyPoints(tables, state)
    const { levels } = state.home.technology
    const list = []
    // 6102 rebuilds from the hot table, filling missing nodes with level 0.
    // Include manual candidates at their level gate even if parents are locked.
    for (const [type, nodes] of technologyCatalog(tables).categories) {
        const group = { type, list: [] }
        for (const node of nodes) {
            const record = levels[node.tree.id]
            if (record || homeCondition(node.upgrades[1]?.unlockCondi1, state))
                group.list.push(technologyNode(node, record))
        }
        list.push(group)
    }
    return {
        point: points.available,
        totalPoint: points.total,
        level: state.player.basic_info.lv,
        list,
    }
}
