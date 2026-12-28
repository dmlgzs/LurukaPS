import { compileFinishCondition, evaluateFinishCondition } from './finish-condition-engine.js'
import { hasGrowupAssistant } from './growup-assistant-state.js'

const caches = new WeakMap()
const shapes = new Map([
    [80001, 4],
    [80003, 3],
    [80004, 3],
    [80005, 3],
    [80006, 3],
    [80009, 4],
    [80010, 3],
    [80011, 3],
    [80012, 3],
    [80013, 4],
    [80014, 3],
    [80015, 3],
    [80016, 3],
    [80017, 4],
    [80018, 3],
    [80019, 4],
    [80020, 3],
    [80021, 3],
    [80022, 3],
    [80023, 4],
    [80024, 4],
    [80025, 5],
    [80026, 4],
    [80027, 5],
    [80028, 3],
])
const count = (rows = [], key = 0) => rows.reduce((sum, row) => sum + (!key || row.key === key ? row.value : 0), 0)

export const normalizeGrowupCondition = (rule) => String(rule).replace(/(?<!\|)\|(?!\|)/g, '&&')

export function growupCondition(system, rule, g, expectedSystem = system.runSystems.get(g)) {
    if (!rule) return true
    let cache = caches.get(system)
    if (!cache) caches.set(system, (cache = new Map()))
    let program = cache.get(rule)
    if (!program) {
        // Cul tables use a single|between complete clauses as AND. Normalize
        // that table dialect,then reuse the shared boolean engine unchanged.
        program = compileFinishCondition(normalizeGrowupCondition(rule), {
            target: 1,
            scope: 'cultivation-current-system',
            resolve: (tokens) => (tokens.length === shapes.get(tokens[0]) ? { target: 1 } : null),
        })
        cache.set(rule, program)
        if (cache.size > 1024) cache.delete(cache.keys().next().value)
        if (!program.supported)
            console.warn('[growup-condition]', JSON.stringify({ rule, action: 'unsupported-condition-closed' }))
    }
    return (
        evaluateFinishCondition(program, ({ tokens }) => {
            const [kind, id, a, b, c] = tokens
            if (expectedSystem !== undefined && id !== expectedSystem) return 0
            const entry = system.permanentEntries.get(g),
                definitions = system.tables.get('game_events_cul_end'),
                endings = (g.end_data?.complete_end ?? []).filter((row) =>
                    definitions.some((item) => item.systemId === id && item.endingId === row.id),
                ),
                ledger = entry?.growupPermanent,
                data = kind <= 80017 ? g.cond_accum_data : g.cond_round_data
            let result = false
            if (kind === 80001) result = (g.growup_train_attr?.find((row) => row.attr_id === a)?.attr_value ?? 0) >= b
            else if (kind === 80003) result = new Set(endings.map((row) => row.id)).size >= a
            else if (kind === 80004) result = endings.some((row) => row.id === a)
            else if (kind === 80005)
                result =
                    hasGrowupAssistant(g, a) &&
                    system.tables.get('game_events_cul_assist').some((row) => row.systemId === id && row.assistId === a)
            else if (kind === 80006) result = endings.some((row) => BigInt(row.top_rating ?? 0) >= BigInt(a))
            else if (kind === 80009) {
                const rank = system.tables
                    .get('game_events_cul_attrRate')
                    .find((row) => row.eventid === id && row.rating === b)
                result =
                    !!rank && (g.growup_train_attr?.find((row) => row.attr_id === a)?.attr_value ?? 0) >= rank.needAttr
            } else if (kind === 80010) result = ledger?.unlocked.includes(a) ?? false
            else if (kind === 80011) result = (g.assist_chars?.length ?? 0) >= a
            else if (kind === 80012) result = (ledger?.unlocked.length ?? 0) >= a
            else if ([80013, 80019].includes(kind)) result = count(data?.train_count, a) >= b
            else if ([80014, 80020].includes(kind)) result = (data?.rest_count ?? 0) >= a
            else if (kind === 80015) result = (data?.event_step_count ?? 0) >= a
            else if (kind === 80021)
                result =
                    entry?.growupRuntime?.eventStepsAtStart !== undefined &&
                    (g.cond_accum_data?.event_step_count ?? 0) - entry.growupRuntime.eventStepsAtStart >= a
            else if ([80016, 80022].includes(kind)) result = (data?.train_stamina ?? 0) >= a
            else if ([80017, 80023].includes(kind)) result = count(data?.event_money, a) >= b
            else if (kind === 80018) result = g.cur_starting_id === a
            else if (kind === 80024) result = count(data?.effect_count, a) >= b
            else if (kind === 80025)
                result =
                    (data?.spend_money ?? []).reduce(
                        (sum, row) => sum + ((!a || row.key1 === a) && (!b || row.key2 === b) ? row.value : 0),
                        0,
                    ) >= c
            else if (kind === 80026) result = (g.assist_chars?.find((row) => row.assist_char_id === a)?.bond ?? 0) >= b
            else if (kind === 80027) {
                const value = g.rand_info?.find((row) => row.id === a)?.value ?? 0
                result = value >= b && value <= c
            } else if (kind === 80028) result = (entry?.growupFinance?.data.cur_money ?? 0) >= a
            return result ? 1 : 0
        }).complete === true
    )
}
