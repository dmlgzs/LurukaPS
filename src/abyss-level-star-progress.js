import policy from '../configs/abyss-achievement-policy.json' with { type: 'json' }
import { abyssTables } from './abyss-catalog.js'
import { configTime } from './shops.js'

const caches = new WeakMap(),
    warned = new Set(),
    uint = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff,
    time = (n) => Number.isSafeInteger(n) && n >= 0,
    positive = (n) => uint(n) && n > 0,
    object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
function diagnose(reason) {
    if (warned.has(reason)) return
    warned.add(reason)
    try {
        console.warn(
            '[abyss-level-stars] ' + JSON.stringify({ reason, action: 'preserve-progress-skip-unproven-stars' }),
        )
    } catch {}
}
function catalogue(tables) {
    if (!policy.enabled) return null
    if (
        policy.version !== 1 ||
        policy.origin !== 'LOCAL' ||
        policy.officiallyVerified !== false ||
        policy.model !== 'saved-configured-mode-ordinal-stars' ||
        policy.rotation !== 'known-started-season-by-saved-id' ||
        policy.history !== 'existing-passed-level-properties-only'
    ) {
        diagnose('unsupported-source-policy')
        return null
    }
    if (caches.has(tables)) return caches.get(tables)
    const current = abyssTables(tables),
        modes = new Map(),
        seasons = new Map(),
        maxima = new Map()
    const levels = (text, mode) => {
        const ids = String(text ?? '')
            .split('|')
            .map(Number)
        if (!ids.length || !ids.every(positive) || new Set(ids).size !== ids.length) return null
        const rows = ids.map((id) => current.find('abbys_level', id))
        return rows.every((row) => row?.mode === mode && positive(row.star)) ? rows : null
    }
    for (const mode of [1, 2, 3]) {
        const config = current.find('abbys_mode', mode)
        if (!config) continue
        modes.set(mode, mode === 3 ? null : levels(config.level, mode))
    }
    if (modes.has(3))
        for (const row of current.get('abbys_time')) {
            let start
            try {
                start = configTime(row.startTime)
            } catch {
                continue
            }
            const list = levels(row.level, 3)
            if (!positive(row.id) || !time(start) || !list) continue
            // Duplicate season identity is ambiguous even when its lists match.
            seasons.set(row.id, seasons.has(row.id) ? null : { start, levels: list })
        }
    for (const [mode, list] of modes) {
        const lists = mode === 3 ? [...seasons.values()].filter(Boolean).map((r) => r.levels) : list ? [list] : []
        maxima.set(
            mode,
            lists.reduce((values, rows) => {
                rows.forEach((row, i) => {
                    values[i] = Math.max(values[i] ?? 0, row.star)
                })
                return values
            }, []),
        )
    }
    const condition = current.find('common_condition', 15055),
        result = condition?.name === 'AbbysTypeStarPass' && condition.type === 0 ? { modes, seasons, maxima } : null
    if (!result) diagnose('current-condition-unavailable')
    caches.set(tables, result)
    return result
}
export function abyssLevelStarRule(tables, tokens) {
    if (!Array.isArray(tokens) || tokens.length !== 4 || tokens[0] !== 15055 || !tokens.slice(1).every(positive))
        return false
    return (catalogue(tables)?.maxima.get(tokens[1])?.[tokens[2] - 1] ?? 0) >= tokens[3]
}
export function abyssLevelStarValue(tables, state, tokens, now, facts = new Map(), schedule) {
    if (!abyssLevelStarRule(tables, tokens)) return null
    const [, mode, ordinal] = tokens,
        key = 'abyss-level-stars:' + mode + ':' + ordinal + ':' + now
    if (facts.has(key)) return facts.get(key)
    const model = catalogue(tables)
    let saved = state.abyss?.modes?.[mode],
        list = model.modes.get(mode)
    if (mode === 3) {
        // Compile only static memberships. Runtime selection always uses the
        // saved identity and canonical clock, never machine time or latest ID.
        if (!time(now)) return null
        saved = state.abyss?.rotation
        if (saved !== undefined) {
            if (!object(saved) || !positive(saved.id) || !model.seasons.get(saved.id)) {
                diagnose('unknown-or-invalid-saved-season')
                return null
            }
            const season = model.seasons.get(saved.id)
            if (season.start > now) {
                schedule?.('abyss-level-stars', season.start)
                return 0
            }
            list = season.levels
        }
    }
    let value = 0
    if (saved !== undefined) {
        if (!object(saved) || (saved.levels !== undefined && !object(saved.levels))) {
            diagnose('invalid-saved-level-properties')
            return null
        }
        const level = list?.[ordinal - 1]
        if (!level) return 0
        const record = saved.levels?.[level.id]
        if (record !== undefined) {
            if (
                !object(record) ||
                typeof record.passed !== 'boolean' ||
                !uint(record.star_num) ||
                record.star_num > level.star
            ) {
                diagnose('invalid-saved-level-stars')
                return null
            }
            value = record.passed ? record.star_num : 0
        }
    }
    // One request projection serves the one-star and three-star leaves.
    facts.set(key, value)
    return value
}
