import policy from '../configs/crisis-keys-policy.json' with { type: 'json' }
import { dungeonWeek } from './weekly-dungeons.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { requestStateWrite } from './request-writes.js'

const catalogues = new WeakMap()
const positive = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function keys(tables) {
    if (catalogues.has(tables)) return catalogues.get(tables)
    const values = new Map(tables.get('game').map((r) => [r.title, r.value]))
    const entries = policy.sources.map((name) => {
        const [id, limit, ...extra] = String(values.get(name + '_LIMIT'))
            .split('|')
            .map(Number)
        const grant = Number(values.get(name + '_GRANT'))
        ensure(
            !extra.length && positive(id) && positive(limit) && positive(grant) && tables.find('currency', id),
            'Invalid crisis key grant or recovery limit',
            ErrorCode.GameConfig,
        )
        return { id, limit: BigInt(limit), grant: BigInt(grant) }
    })
    ensure(
        new Set(entries.map((r) => r.id)).size === entries.length,
        'Duplicate crisis key grant',
        ErrorCode.GameConfig,
    )
    catalogues.set(tables, entries)
    return entries
}

export function crisisKeysDue(tables, state, now) {
    return state.crisisKeyWeek === undefined || dungeonWeek(tables, now) > state.crisisKeyWeek
}

// Only the weekly credits are capped. Chest charges and ordinary rewards
// continue to use the player's actual balance, including any excess.
export function prepareCrisisKeys(tables, state, now, capturedAt) {
    const week = dungeonWeek(tables, now),
        previous = state.crisisKeyWeek
    ensure(previous === undefined || Number.isSafeInteger(previous), 'Invalid crisis key week', ErrorCode.GameConfig)
    if (previous !== undefined && week <= previous) return []
    const attrs = state.player.attr_infos.attrs,
        changed = []
    // Only balances present in a dated snapshot can accrue earlier weeks.
    // A missing currency still receives just the initial weekly grant.
    const start = previous ?? (capturedAt !== undefined && capturedAt < now ? dungeonWeek(tables, capturedAt) : week)
    const weeks = BigInt(week - start)
    for (const { id, limit, grant } of keys(tables)) {
        const matches = attrs.filter((row) => row.attr_id === id)
        ensure(
            matches.length <= 1 && (previous === undefined || matches.length === 1),
            'Missing or duplicate crisis key balance',
            ErrorCode.GameConfig,
        )
        let row = matches[0]
        if (row) {
            const value = row.attr_val
            ensure(
                (typeof value === 'string' || Number.isSafeInteger(value)) &&
                    /^(0|[1-9]\d{0,19})$/.test(value) &&
                    BigInt(value) <= 0xffffffffffffffffn,
                'Invalid crisis key balance',
                ErrorCode.GameConfig,
            )
            if (!weeks || BigInt(value) >= limit) continue
        } else {
            row = { attr_id: id, attr_val: '0' }
            attrs.push(row)
        }
        const next = BigInt(row.attr_val) + (matches.length ? weeks : 1n) * grant
        row.attr_val = String(next > limit ? limit : next)
        changed.push(row)
    }
    state.crisisKeyWeek = week
    requestStateWrite(state, 'crisisKeyWeek')
    if (changed.length) requestStateWrite(state, 'player.attr_infos')
    return changed
}
