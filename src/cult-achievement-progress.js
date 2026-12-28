import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { growupAssistantCount, hasGrowupAssistant } from './growup-assistant-state.js'
import { cultRankOwnValue } from './activity-cult-rank.js'
import { observedCultRank } from './cult-rank-context.js'
import { nextCultRankBoundary } from './cult-rank-progress.js'
import { growupDebtSpent, requireGrowupAchievementPolicy } from './growup-achievement-facts.js'
import { readDraftField } from './dirty-rows.js'

const uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff
const positive = (n) => uint(n) && n > 0
const counterNames = new Map([
    [80013, 'GrowUpTrainCount'],
    [80014, 'GrowUpRestCount'],
    [80015, 'GrowUpEventStepCount'],
])

export function compileCultCondition(tables, tokens) {
    const [kind, system, selector, rank] = tokens ?? []
    if (
        (!counterNames.has(kind) && ![16044, 16045, 80003, 80005, 80008, 80009, 80011].includes(kind)) ||
        !positive(system)
    )
        return null
    const activities = tables.get('game_events').filter((r) => r.type === 60 && r.systemId === system)
    if (activities.length !== 1) return null
    const config = tables.get('game_events_cul').find((r) => r.Id === system)
    if (!config) return null
    if (counterNames.has(kind)) {
        if (tables.find('common_condition', kind)?.name !== counterNames.get(kind)) return null
        if (kind === 80013) {
            if (tokens.length !== 4 || !uint(selector) || !positive(rank)) return null
            if (
                selector &&
                !tables
                    .get('game_events_cul_train')
                    .some((row) => row.systemId === system && row.trainOption === selector)
            )
                return null
            return { kind, activity: activities[0].id, training: selector, target: rank }
        }
        return tokens.length === 3 && positive(selector) ? { kind, activity: activities[0].id, target: selector } : null
    }
    if ([16044, 16045].includes(kind)) {
        if (tokens.length !== 3 || !positive(selector)) return null
        requireGrowupAchievementPolicy()
        const name = kind === 16044 ? 'GrowUpDebtNum' : 'GrowUpSkillLevel'
        if (tables.find('common_condition', kind)?.name !== name) return null
        if (kind === 16044)
            return tables.get('game_events_cul_credit').some((r) => r.eventsid === system)
                ? { kind, activity: activities[0].id, target: selector }
                : null
        const grades = tables
            .get('game_events_cul_attrRate')
            .filter((r) => r.eventid === system && r.ratingText === 'SSS')
        const attrs = tables.get('game_events_cul_attr').filter((r) => r.systemId === system)
        if (
            grades.length !== 1 ||
            !positive(grades[0].needAttr) ||
            !positive(config.maxAttr) ||
            grades[0].needAttr > config.maxAttr ||
            !attrs.length ||
            !attrs.every((r) => positive(r.AttrId)) ||
            new Set(attrs.map((r) => r.AttrId)).size !== attrs.length ||
            selector > attrs.length
        )
            return null
        return {
            kind,
            activity: activities[0].id,
            target: selector,
            attrs: new Set(attrs.map((r) => r.AttrId)),
            threshold: grades[0].needAttr,
            maximum: config.maxAttr,
        }
    }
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
    if (kind === 80011 && tokens.length === 3 && positive(selector)) {
        const assistants = tables.get('game_events_cul_assist').filter((row) => row.systemId === system)
        const definitions = new Set(assistants.map((row) => row.assistId))
        if (
            !assistants.length ||
            !assistants.every((row) => positive(row.assistId)) ||
            definitions.size !== assistants.length ||
            selector > definitions.size
        )
            return null
        return { kind, activity: activities[0].id, definitions, target: selector }
    }
    if (kind === 80008 && tokens.length === 3 && positive(selector) && selector <= 10000) {
        if (!tables.get('game_events_cul_serverrank').some((row) => row.gameeventid === system && row.isrank === 1))
            return null
        return { kind, activity: activities[0].id, tokens: [...tokens], threshold: selector, target: 1 }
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
        const leaf = compileCultCondition(tables, ast.tokens)
        return [16044, 16045, 80003, 80005, 80008, 80011].includes(leaf?.kind) && leaf.target === param
            ? { leaves: [leaf], alternative: false }
            : null
    }
    if (ast?.type !== 'or' || !positive(param)) return null
    const leaves = []
    const visit = (node) => {
        if (node?.type === 'or') return visit(node.left) && visit(node.right)
        if (node?.type !== 'leaf') return false
        const leaf = compileCultCondition(tables, node.tokens)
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

export function currentCultEndingCount(state, leaf) {
    const rows = readDraftField(state, 'activities')?.[leaf.activity]?.growup?.end_data?.complete_end ?? []
    ensure(Array.isArray(rows), 'Cultivation ending book is damaged', ErrorCode.GameConfig)
    if (!rows.length) return 0
    // Keep retired entries in the book. Only distinct current endings count.
    const seen = new Set()
    for (const row of rows) if (leaf.endings.has(row?.id)) seen.add(row.id)
    return seen.size
}

export function cultAchievementValue(state, rule, { tables, now, facts, schedule } = {}) {
    const values = rule.leaves.map((leaf) => {
        if (leaf.kind === 80008) {
            if (!tables || !Number.isSafeInteger(now)) return null
            // The existing approved LOCAL80008 qualification uses permyriad.
            // The client's GetHighestGlobalRank helper mixes percent units.
            const own = cultRankOwnValue(tables, state, leaf.tokens, leaf.activity, now)
            // Cross-account standings can change between requests in the same second.
            schedule?.('cult-rank', own === null ? now : nextCultRankBoundary(leaf.activity, now))
            if (own !== null) return Number(own >= leaf.threshold)
            const current = observedCultRank(state, leaf.activity, now)
            if (current === undefined) return null
            if (!current) return 0
            ensure(
                Number.isSafeInteger(current.qualification) &&
                    current.qualification > 0 &&
                    current.qualification <= 10000,
                'Cultivation ranking qualification is damaged',
                ErrorCode.GameConfig,
            )
            return Number(current.qualification <= leaf.threshold)
        }
        if (leaf.kind === 80003) {
            const key = `finish-current-cult-endings:${leaf.activity}`
            if (facts?.has(key)) return facts.get(key)
            const count = currentCultEndingCount(state, leaf)
            facts?.set(key, count)
            return count
        }
        const entry = readDraftField(state, 'activities')?.[leaf.activity],
            g = entry?.growup
        if (leaf.kind === 16044) return growupDebtSpent(entry)
        if (!g) return 0
        if (leaf.kind === 80013) {
            const key = `finish-cult-train-counts:${leaf.activity}`
            let counts = facts?.get(key)
            if (!counts) {
                counts = new Map()
                let total = 0
                const rows = g.cond_accum_data?.train_count ?? []
                ensure(Array.isArray(rows), 'Cultivation accumulated training counts are damaged', ErrorCode.GameConfig)
                for (const row of rows) {
                    ensure(
                        positive(row?.key) && uint(row?.value) && !counts.has(row.key),
                        'Cultivation accumulated training count is damaged',
                        ErrorCode.GameConfig,
                    )
                    counts.set(row.key, row.value)
                    total += row.value
                    ensure(uint(total), 'Cultivation accumulated training total is damaged', ErrorCode.GameConfig)
                }
                counts.set(0, total)
                facts?.set(key, counts)
            }
            return counts.get(leaf.training) ?? 0
        }
        if (leaf.kind === 80014 || leaf.kind === 80015) {
            const field = leaf.kind === 80014 ? 'rest_count' : 'event_step_count',
                value = g.cond_accum_data?.[field] ?? 0
            ensure(uint(value), 'Cultivation accumulated action count is damaged', ErrorCode.GameConfig)
            return value
        }
        if (leaf.kind === 16045) {
            if (!g.cur_starting_id) return 0
            const attrs = g.growup_train_attr
            ensure(
                Array.isArray(attrs) &&
                    new Set(attrs.map((r) => r?.attr_id)).size === attrs.length &&
                    attrs.every(
                        (r) => leaf.attrs.has(r?.attr_id) && uint(r.attr_value) && r.attr_value <= leaf.maximum,
                    ),
                'Cultivation current ability attributes are damaged',
                ErrorCode.GameConfig,
            )
            return attrs.filter((r) => r.attr_value >= leaf.threshold).length
        }
        if (leaf.kind === 80011) return growupAssistantCount(g, leaf.definitions)
        if (leaf.kind === 80005) {
            return Number(hasGrowupAssistant(g, leaf.assistant))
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
