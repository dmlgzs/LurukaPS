import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const curves = new WeakMap()
export function soulExperienceCurve(tables, rarity) {
    const rows = tables.get('soulessence_level')
    let index = curves.get(rows)
    if (!index) curves.set(rows, (index = new Map()))
    if (!index.has(rarity)) {
        const levels = rows.filter((row) => row.rarity === rarity).sort((a, b) => a.lv - b.lv)
        ensure(
            levels.every(
                (row, i) =>
                    row.lv === i + 1 &&
                    Number.isSafeInteger(row.exp_all) &&
                    row.exp_all >= 0 &&
                    (!i || row.exp_all > levels[i - 1].exp_all),
            ),
            'Invalid soul experience curve',
            ErrorCode.GameConfig,
        )
        index.set(rarity, levels)
    }
    return index.get(rarity)
}

const rankGroups = new WeakMap()
function rankCurve(tables, id) {
    const source = tables.get('soulessence_rank')
    let groups = rankGroups.get(source)
    if (!groups) {
        groups = new Map()
        for (const row of source) {
            if (!groups.has(row.relatedId)) groups.set(row.relatedId, [])
            groups.get(row.relatedId).push(row)
        }
        for (const rows of groups.values()) rows.sort((a, b) => a.rank - b.rank)
        rankGroups.set(source, groups)
    }
    const rows = groups.get(id)
    ensure(rows?.length, 'Soul rank configuration unavailable', ErrorCode.SoulEssenceHadNotRank)
    ensure(
        rows.every(
            (row, index) =>
                row.rank === index + 1 &&
                row.rank <= 8 &&
                Number.isSafeInteger(row.rankLevelLimit) &&
                row.rankLevelLimit > 0 &&
                (index === 0 || row.rankLevelLimit > rows[index - 1].rankLevelLimit),
        ),
        'Malformed soul level limit curve',
        ErrorCode.GameConfig,
    )
    return rows
}

// SoulEssenceManager.getMaxUnlockedRank walks the current item's bands.
// Only the table rows are shared; re-evaluate the player's level on each use.
export function soulLevelLimit(tables, state, item) {
    const rows = rankCurve(tables, item.id)
    ensure(
        Number.isInteger(item.rank) && rows.some((row) => row.rank === item.rank),
        'Invalid saved soul essence rank',
        ErrorCode.GameConfig,
    )
    const level = state.player.basic_info.lv
    ensure(Number.isSafeInteger(level) && level > 0, 'Invalid saved player level', ErrorCode.GameConfig)
    let selected = rows[0]
    for (const row of rows) {
        selected = row
        const condition = row.condition
        if (!condition || condition === '0') continue
        ensure(typeof condition === 'string', 'Malformed soul unlock condition', ErrorCode.GameConfig)
        const [kind, required, ...extra] = condition.split('|').map(Number)
        ensure(
            !extra.length && Number.isSafeInteger(kind) && Number.isSafeInteger(required) && required > 0,
            'Malformed soul unlock condition',
            ErrorCode.GameConfig,
        )
        ensure(kind === 2004, 'Soul level unlock condition is not implemented', ErrorCode.FunctionClosed)
        // The client includes the first blocked rank as its current level band.
        if (level < required) break
    }
    return { cap: selected.rankLevelLimit, unlockedRank: selected.rank }
}
