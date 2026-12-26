import { AsyncLocalStorage } from 'node:async_hooks'
import { homeCurrencyAcquisitionIntent } from './home-currency-acquisition.js'
import { recordBattlePassConsumption } from './battle-pass-tasks.js'
import { recordResourceSpending } from './resource-spending-progress.js'
import { requestStateWrite, requestFact } from './request-writes.js'

const requests = new AsyncLocalStorage()
// No clock/table reference is persisted on a player. The lease also covers
// derived work after the handler, but expires when the dispatch returns.
export function withCurrencySpendingRequest(action) {
    const scope = { active: true, states: new WeakMap() }
    return requests.run(scope, () => {
        try {
            return action()
        } finally {
            scope.active = false
        }
    })
}
export function bindCurrencySpendingContext(context) {
    const scope = requests.getStore()
    const tables = context?.tables ?? scope?.tables,
        now = context?.now ?? scope?.now
    if (scope?.active && context?.state && typeof context.state === 'object' && tables && Number.isFinite(now))
        scope.states.set(context.state, { tables, now })
}
export function setCurrencySpendingRequest(tables, now) {
    const scope = requests.getStore()
    if (scope?.active) {
        scope.tables = tables
        scope.now = now
    }
}
// Reward drafts (including mail copies) share the dispatch's server clock.
export function resourceRequestTime() {
    const scope = requests.getStore()
    return scope?.active ? scope.now : undefined
}
export function invokeResourceHandler(handler, context, request) {
    bindCurrencySpendingContext(context)
    return handler(context, request)
}
export function observeCurrencySpend(state, id, amount) {
    return observeResourceSpend(state, 10, id, amount)
}
export function observeItemSpend(state, id, amount) {
    return observeResourceSpend(state, 3, id, amount)
}
function observeResourceSpend(state, type, id, amount) {
    const scope = requests.getStore(),
        context = scope?.active && scope.states.get(state)
    if (!context || homeCurrencyAcquisitionIntent(state) !== 'normal') return false
    const journey = recordResourceSpending(context.tables, state, type, id, amount)
    const battlePass = type === 10 && recordBattlePassConsumption(context.tables, state, type, id, amount, context.now)
    if (journey) requestStateWrite(state, 'resourceSpendingProgress')
    if (battlePass) requestStateWrite(state, 'battlePass')
    requestFact(state, 'resource.spent', { type, id, amount })
    return journey || battlePass
}
