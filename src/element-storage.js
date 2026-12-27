import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const elements = new WeakMap()
function elementIds(tables) {
    let ids = elements.get(tables)
    if (!ids) {
        const row = tables.get('game').find((r) => r.title === 'ELEMENT_CURRENCY_SINGLE')
        ids = new Set(
            String(row?.value ?? '')
                .split('|')
                .filter(Boolean)
                .map(Number),
        )
        elements.set(tables, ids)
    }
    return ids
}

// LOCAL: keep hold limits source-specific. Ordinary crafting, collection and
// task grants may exceed capacity. Never trim a balance when rebuilding limits.
// TODO verify ordinary overflow on the official server.
// MyPlayerData.GetElementCurrencyMaxNum adds extraLimit to the currency
// table. Rebuild from placed instances only, never from production history.
export function syncElementStorage(tables, state) {
    const totals = new Map()
    for (const build of state.home.builds) {
        if (!build.locate || ![1, 4].includes(build.status)) continue
        const config = tables.find('home_building', build.build_id)
        if (!config?.elementalCurrencyLimitIncrease) continue
        for (const entry of config.elementalCurrencyLimitIncrease.split('|')) {
            const [id, amount, ...extra] = entry.split('#').map(Number)
            const total = (totals.get(id) ?? 0) + amount
            ensure(
                !extra.length &&
                    elementIds(tables).has(id) &&
                    Number.isSafeInteger(amount) &&
                    amount > 0 &&
                    total <= 0xffffffff,
                'Invalid elemental storage increase',
                ErrorCode.GameConfig,
            )
            totals.set(id, total)
        }
    }
    const attrs = state.player.attr_infos.attrs
    for (const attr of attrs) {
        if (!totals.has(attr.attr_id) && (attr.extra_limit == null || !elementIds(tables).has(attr.attr_id))) continue
        attr.extra_limit = String(totals.get(attr.attr_id) ?? 0)
        totals.delete(attr.attr_id)
    }
    for (const [attr_id, extra] of totals) attrs.push({ attr_id, attr_val: '0', extra_limit: String(extra) })
}

// The existing level-drop cap already uses holdLimit. Preserve the rules
// for other currencies and never reduce an existing over-limit balance.
export function levelDropCapacity(tables, currency, attr) {
    const base = BigInt(currency.holdLimit)
    if (attr?.extra_limit == null || !elementIds(tables).has(currency.id)) return base
    ensure(
        /^(0|[1-9]\d*)$/.test(String(attr.extra_limit)) && BigInt(attr.extra_limit) <= 0xffffffffn,
        'Invalid elemental storage capacity',
        ErrorCode.GameConfig,
    )
    return base + BigInt(attr.extra_limit)
}
