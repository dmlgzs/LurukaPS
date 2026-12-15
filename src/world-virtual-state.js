import configured from '../configs/world-virtual-state-rules.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const prefabs = new Map(configured.prefabs.map((rule) => [rule.path, rule.controllers]))

export function worldVirtualStateRule(tables, row, spawner) {
    const values = String(row.expandParams ?? '')
        .split('|')
        .filter((part) => part.split('#')[0] === 'netSyncVirtualState')
    if (!values.length) return null
    ensure(
        values.length === 1 && /^netSyncVirtualState#[+-]?\d+$/.test(values[0]),
        'Invalid virtual-state sync parameter',
        ErrorCode.GameConfig,
    )
    if (Number(values[0].split('#')[1]) !== 1) return null
    const item = tables.find('world_item', spawner.resourceId)
    ensure(
        item && item.useVirtualState === 1,
        'Virtual-state world item configuration unavailable',
        ErrorCode.GameConfig,
    )
    const controllers = prefabs.get(String(item.resPath).split(',')[0])
    ensure(controllers, 'Virtual-state prefab packing requires support', ErrorCode.FunctionClosed)
    return controllers
}

export function validVirtualStateCode(controllers, code) {
    if (!Number.isInteger(code) || code <= 0 || code > 0xffffffff) return false
    // Current client packs stateIndex+1 into four bits at controllerIndex*4.
    // Zero means an absent slot; it cannot authorize an unknown controller.
    for (let index = 0; index < 8; index++) {
        const slot = (code >>> (index * 4)) & 15
        if (slot && !controllers.find((row) => row.index === index)?.states.some((row) => row.index === slot - 1))
            return false
    }
    return true
}
