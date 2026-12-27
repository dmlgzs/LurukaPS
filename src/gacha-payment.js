import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { spend, spendCurrency } from './inventory.js'
import { grantRewards } from './rewards.js'
import { exchangeOrigin } from './currency-exchange.js'
import { requireClearCurrencyDebt, spendPaidCurrency } from './paid-currency.js'

const uint = (n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff
function product(a, b) {
    const n = a * b
    ensure(uint(n), 'Gacha exchange amount overflow', ErrorCode.GameConfig)
    return n
}
function currency(state, id) {
    if (id === 1 || id === 2) {
        const n = state.player.basic_info[id === 1 ? 'diamond' : 'gold']
        ensure(Number.isSafeInteger(n) && n >= 0, 'Invalid gacha currency balance', ErrorCode.GameConfig)
        return BigInt(n)
    }
    const text = String(state.player.attr_infos.attrs.find((a) => a.attr_id === id)?.attr_val ?? '0')
    ensure(/^\d+$/.test(text), 'Invalid gacha currency balance', ErrorCode.GameConfig)
    return BigInt(text)
}

// ModuleGachaPool.CheckGachaEnough confirms the exchange and directly sends
// 9701. It never sends 6032 first. Pay only the ticket shortage, atomically with
// the draw; no independent purchase transaction or extra reward presentation.
export function payGachaTickets(c, tables, ticketId, fee) {
    if (!fee) return
    requireClearCurrencyDebt(c.state)
    const available = c.state.player.sbag_infos.items
        .filter((item) => item.itemid === ticketId && (!item.deadtime || item.deadtime > c.now))
        .reduce((n, item) => n + item.itemnum, 0)
    ensure(Number.isSafeInteger(available) && available >= 0, 'Invalid gacha ticket balance', ErrorCode.GameConfig)
    if (available < fee) {
        const ticket = exchangeOrigin(tables, 3, ticketId)
        const batches = Math.ceil((fee - available) / ticket.output.itemnum)
        const cost = product(ticket.row.itemNum, batches)
        const held = currency(c.state, ticket.row.itemId)
        if (held < BigInt(cost)) {
            const fallback = exchangeOrigin(tables, 10, ticket.row.itemId)
            const exchanges = Math.ceil(Number(BigInt(cost) - held) / fallback.output.itemnum)
            const inputCost = product(fallback.row.itemNum, exchanges)
            if (fallback.row.itemId === 901 || fallback.row.itemId === 902) spendPaidCurrency(c.state, inputCost)
            else spendCurrency(c.state, fallback.row.itemId, inputCost)
            grantRewards(tables, c.state, [
                { ...fallback.output, itemnum: product(fallback.output.itemnum, exchanges) },
            ])
        }
        spendCurrency(c.state, ticket.row.itemId, cost)
        grantRewards(tables, c.state, [{ ...ticket.output, itemnum: product(ticket.output.itemnum, batches) }])
    }
    spend(c.state, new Map([[ticketId, fee]]), 0, c.now)
}
