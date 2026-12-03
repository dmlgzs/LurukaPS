import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0

function source(tables, tokens) {
    const [kind, system, selector, rank] = tokens ?? []
    if (![80003, 80005, 80009].includes(kind) || !positive(system)) return null
    const activities = tables.get('game_events').filter((r) => r.type === 60 && r.systemId === system)
    if (activities.length !== 1) return null
    const config = tables.get('game_events_cul').find((r) => r.Id === system)
    if (!config) return null
    if (kind === 80003 && tokens.length === 3 && positive(selector)) {
        const endings = tables.get('game_events_cul_end').filter((r) => r.systemId === system)
        if (!endings.length || !endings.every((r) => positive(r.endingId))) return null
        return { kind, activity: activities[0].id, endings: new Set(endings.map((r) => r.endingId)), target: selector }
    }
    if (kind === 80005 && tokens.length === 3 && positive(selector)) {
        const assistants = tables
            .get('game_events_cul_assist')
            .filter((r) => r.systemId === system && r.assistId === selector)
        return assistants.length === 1 ? { kind, activity: activities[0].id, assistant: selector, target: 1 } : null
    }
    if (kind !== 80009 || tokens.length !== 4 || !positive(selector) || !positive(rank)) return null
    const rates = tables.get('game_events_cul_attrRate').filter((r) => r.eventid === system && r.rating === rank)
    if (
        rates.length !== 1 ||
        !uint(rates[0].needAttr) ||
        !positive(config.maxAttr) ||
        rates[0].needAttr > config.maxAttr ||
        !tables.get('game_events_cul_attr').some((r) => r.systemId === system && r.AttrId === selector)
    )
        return null
    const grades = tables.get('game_events_cul_attrRate').filter((r) => r.eventid === system)
    if (
        !grades.every((r) => positive(r.rating) && uint(r.needAttr)) ||
        new Set(grades.map((r) => r.rating)).size !== grades.length
    )
        return null
    return { kind, activity: activities[0].id, attr: selector, rank, grades, maximum: config.maxAttr }
}

// Independently recovered current condition contracts. An OR
// of runtime attribute ratings uses the highest matching grade; it is not a
// sum of four attributes or a vector of earned endings.
export function compileCultAchievement(tables, ast, param) {
    if (ast?.type === 'leaf') {
        const leaf = source(tables, ast.tokens)
        return [80003, 80005].includes(leaf?.kind) && leaf.target === param
            ? { leaves: [leaf], alternative: false }
            : null
    }
    if (ast?.type !== 'or' || !positive(param)) return null
    const leaves = []
    const visit = (node) => {
        if (node?.type === 'or') return visit(node.left) && visit(node.right)
        if (node?.type !== 'leaf') return false
        const leaf = source(tables, node.tokens)
        if (!leaf || ![80005, 80009].includes(leaf.kind) || (leaf.kind === 80005 ? param !== 1 : leaf.rank !== param))
            return false
        if (leaves.length && (leaf.kind !== leaves[0].kind || leaf.activity !== leaves[0].activity)) return false
        leaves.push(leaf)
        return true
    }
    if (!visit(ast) || leaves.length < 2 || leaves.length > 16) return null
    if (
        new Set(leaves.map((r) => `${r.kind}:${r.activity}:${r.assistant ?? r.attr}:${r.target ?? r.rank}`)).size !==
        leaves.length
    )
        return null
    return { leaves, alternative: true }
}

export function cultAchievementValue(state, rule) {
    const values = rule.leaves.map((leaf) => {
        const g = state.activities?.[leaf.activity]?.growup
        if (!g) return 0
        if (leaf.kind === 80005) {
            if (!positive(g.cur_starting_id)) return 0
            const assistants = g.assist_chars ?? []
            ensure(
                Array.isArray(assistants) &&
                    assistants.every((r) => positive(r?.assist_char_id)) &&
                    new Set(assistants.map((r) => r.assist_char_id)).size === assistants.length,
                'Cultivation runtime assistants are damaged',
                ErrorCode.GameConfig,
            )
            // Current GrowUpAssistCharInner0602c3af checks RuntimeData's
            // assistant dictionary, not permanent80010 or past ending books.
            return Number(assistants.some((r) => r.assist_char_id === leaf.assistant))
        }
        if (leaf.kind === 80003) {
            const rows = g.end_data?.complete_end ?? []
            ensure(Array.isArray(rows), 'Cultivation ending book is damaged', ErrorCode.GameConfig)
            // Unknown retired IDs are preserved in storage, not invented as
            // current ending-book entries. Repeated completions count once.
            return new Set(rows.filter((r) => leaf.endings.has(r?.id)).map((r) => r.id)).size
        }
        if (!g.cur_starting_id) return 0
        const rows = g.growup_train_attr
        ensure(Array.isArray(rows), 'Cultivation runtime attributes are damaged', ErrorCode.GameConfig)
        const matches = rows.filter((r) => r.attr_id === leaf.attr)
        if (!matches.length) return 0
        ensure(
            matches.length === 1 && uint(matches[0].attr_value) && matches[0].attr_value <= leaf.maximum,
            'Cultivation runtime attribute value is damaged',
            ErrorCode.GameConfig,
        )
        return Math.max(0, ...leaf.grades.filter((r) => matches[0].attr_value >= r.needAttr).map((r) => r.rating))
    })
    return rule.alternative ? Math.max(0, ...values) : values[0]
}
