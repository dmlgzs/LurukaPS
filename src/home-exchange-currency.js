import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function homeExchangeCurrency(tables) {
    const bar = tables.get('ui_top_bar').find((row) => row.viewName === 'PageHomeExchangeSell'),
        resources = String(bar?.resourceBar ?? '')
            .split('|')
            .filter(Boolean)
            .map(Number)
    ensure(resources.length === 1, 'Exchange currency UI binding unavailable', ErrorCode.GameConfig)
    const currency = tables.find('resource_bar_item', resources[0])
    ensure(
        currency?.resourceType === 10 && tables.find('currency', currency.resourceID),
        'Exchange currency configuration unavailable',
        ErrorCode.GameConfig,
    )
    return currency
}
