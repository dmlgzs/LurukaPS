import { ErrorCode } from './error-codes.js'
import { markPamiHeroChange } from './hero-change-sources.js'
import { ensure } from './handlers/common.js'

function countsFor(state) {
    const counts = state.heroAcquisitionCounts ?? state.gacha?.hero_counts ?? {}
    ensure(
        counts && typeof counts === 'object' && !Array.isArray(counts),
        'Invalid saved hero acquisition counts',
        ErrorCode.GameConfig,
    )
    return counts
}
export function nextHeroAcquisitionCount(state, id, owned) {
    const before = countsFor(state)[id] ?? (owned ? 1 : 0)
    ensure(
        Number.isInteger(before) && before >= (owned ? 1 : 0) && before < 0xffffffff,
        'Invalid saved hero acquisition count',
        ErrorCode.GameConfig,
    )
    return before + 1
}
export function recordHeroAcquisition(state, id, owned) {
    const next = nextHeroAcquisitionCount(state, id, owned),
        counts = countsFor(state)
    counts[id] = next
    state.heroAcquisitionCounts = counts
    if (state.gacha) state.gacha.hero_counts = counts
    if (!owned) markPamiHeroChange(state)
    return next
}

// The grade item that stands in for a hero the player already owns, and how
// many grade steps it can pay for.
export function duplicateHeroItem(tables, config) {
    const rows = String(config.gradeUpItem || '')
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [itemid, itemnum, ...rest] = token.split('#').map(Number)
            ensure(
                !rest.length && [itemid, itemnum].every((n) => Number.isSafeInteger(n) && n > 0),
                'Invalid duplicate hero grade item',
                ErrorCode.GameConfig,
            )
            return { itemtype: 3, itemid, itemnum }
        })
    ensure(
        rows.length && tables.find('common_item', rows[0].itemid),
        'Duplicate hero item unavailable',
        ErrorCode.GameConfig,
    )
    ensure(
        rows.every((row) => row.itemid === rows[0].itemid && row.itemnum === rows[0].itemnum),
        'Nonuniform duplicate hero conversion is not implemented',
        ErrorCode.FunctionClosed,
    )
    return { item: rows[0], steps: rows.length }
}
