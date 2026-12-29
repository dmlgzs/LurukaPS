import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { homeBuffMatches, repairedCollectionBuffs } from './home-buffs.js'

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
// table. Rebuild from placed wedges and repaired world collection points.
export function syncElementStorage(tables, state, repairedPoint) {
    const bonuses = repairedCollectionBuffs(tables, state, 5011)
    if (repairedPoint !== undefined && !bonuses.some((buff) => buff.point === repairedPoint)) return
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
    for (const buff of bonuses) {
        const definition = tables.find('home_buff', buff.id)
        ensure(definition, 'Missing world particle storage bonus', ErrorCode.GameConfig)
        ensure(
            definition.type === 1 && definition.algorithmType === 3 && definition.isWorldBuff === 1,
            'Unsupported world particle storage bonus',
            ErrorCode.FunctionClosed,
        )
        ensure(
            buff.values.length === 1 &&
                Number.isSafeInteger(buff.values[0]) &&
                buff.values[0] > 0 &&
                buff.terms.length &&
                buff.terms.every((term) => term.length === 2 && term[0] === 2029 && elementIds(tables).has(term[1])),
            'Invalid world particle storage parameters',
            ErrorCode.GameConfig,
        )
        for (const id of elementIds(tables)) {
            if (!homeBuffMatches(buff, { 2029: id })) continue
            const total = (totals.get(id) ?? 0) + buff.values[0]
            ensure(total <= 0xffffffff, 'Elemental storage capacity overflow', ErrorCode.GameConfig)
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
    return BigInt(currency.holdLimit) + extraCapacity(tables, currency, attr)
}

export function altarSpace(tables, state, id) {
    if (!elementIds(tables).has(id)) return
    const currency = tables.find('currency', id)
    const attr = state.player.attr_infos.attrs.find((row) => row.attr_id === id)
    ensure(
        Number.isSafeInteger(currency?.maxNum) && currency.maxNum > 0 && /^\d+$/.test(String(attr?.attr_val ?? 0)),
        'Invalid altar currency capacity',
        ErrorCode.GameConfig,
    )
    const free = BigInt(currency.maxNum) + extraCapacity(tables, currency, attr) - BigInt(attr?.attr_val ?? 0)
    return Math.max(0, Number(free))
}
function extraCapacity(tables, currency, attr) {
    if (attr?.extra_limit == null || !elementIds(tables).has(currency.id)) return 0n
    ensure(
        /^(0|[1-9]\d*)$/.test(String(attr.extra_limit)) && BigInt(attr.extra_limit) <= 0xffffffffn,
        'Invalid elemental storage capacity',
        ErrorCode.GameConfig,
    )
    return BigInt(attr.extra_limit)
}
