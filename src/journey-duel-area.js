import { duelAreaLevel } from './kibo-duel-progress.js'

const catalogues = new WeakMap()
const uint = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff

export function journeyDuelAreaRule(tables, tokens) {
    return (
        Array.isArray(tokens) &&
        tokens.length === 3 &&
        tokens[0] === 12100 &&
        tokens.slice(1).every(uint) &&
        tables.get('kibo_duel_area_type').some((row) => row.Id === tokens[1]) &&
        tables.get('kibo_duel_area_level').some((row) => row.areaType === tokens[1] && row.level === tokens[2])
    )
}

export function journeyDuelAreaValue(tables, state, tokens, facts = new Map()) {
    if (!journeyDuelAreaRule(tables, tokens)) return null
    const key = 'duel-area-level:' + tokens[1]
    if (!facts.has(key)) facts.set(key, duelAreaLevel(tables, state, tokens[1]))
    return facts.get(key)
}

export function journeyDuelAreaSignature(tables, state) {
    let areas = catalogues.get(tables)
    if (!areas) {
        areas = [
            ...new Set(
                tables.get('journey_task_target').flatMap((row) => {
                    const tokens = String(row.condition).split('|').map(Number)
                    return journeyDuelAreaRule(tables, tokens) && tokens[2] === row.targetParam ? [tokens[1]] : []
                }),
            ),
        ].sort((a, b) => a - b)
        catalogues.set(tables, areas)
    }
    return areas.map((area) => `${area}:${duelAreaLevel(tables, state, area)}`).join(',')
}
