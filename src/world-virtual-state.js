import configured from '../configs/world-virtual-state-rules.json' with { type: 'json' }
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { putWorld, worldView } from './world-object-draft.js'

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

// world_virtual_state_sync says which mechanisms move others. Every token is
// "object#value#mask" over the packed state. The client's switch groups skip
// their targets when all members are synchronised and wait for the server.
const syncTables = new WeakMap()
const tokens = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map((token) => {
            const [id, value, mask] = token.split('#').map(Number)
            ensure(
                [id, value, mask].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff) &&
                    (value & ~mask) >>> 0 === 0,
                'Invalid virtual-state synchronisation rule',
                ErrorCode.GameConfig,
            )
            return { id, value, mask }
        })
function syncRules(tables, mapId) {
    let maps = syncTables.get(tables)
    if (!maps) {
        maps = new Map()
        for (const row of tables.get('world_virtual_state_sync')) {
            const rule = { and: tokens(row.and_condition), or: tokens(row.or_condition), result: tokens(row.result) }
            if (!maps.has(row.scene_id)) maps.set(row.scene_id, [])
            maps.get(row.scene_id).push(rule)
        }
        syncTables.set(tables, maps)
    }
    return maps.get(mapId) ?? []
}
const stepOf = (state, mapId, id) => worldView(state)?.[`${mapId}:${id}`]?.state_data?.step ?? 0
function applyRules(tables, state, mapId, now, rules, accepts) {
    const moved = [],
        holds = ({ id, value, mask }) => (stepOf(state, mapId, id) & mask) >>> 0 === value
    for (const rule of rules) {
        if (!rule.and.every(holds) || (rule.or.length && !rule.or.some(holds))) continue
        if (!rule.and.length && !rule.or.length) continue
        for (const { id, value, mask } of rule.result) {
            const row = tables.find(`worldmap_${mapId}`, id),
                old = stepOf(state, mapId, id),
                step = ((old & ~mask) | value) >>> 0
            // The table still names objects that this version no longer places.
            if (!row || step === old || !accepts(old, mask)) continue
            const key = `${mapId}:${id}`,
                saved = worldView(state)?.[key] ?? {
                    obj_id: id,
                    complete: !!row.initialCompleteState,
                    time: now,
                    next_time: 0,
                }
            putWorld(state, key, {
                ...saved,
                active: saved.active ?? true,
                state_data: { ...saved.state_data, step },
            })
            moved.push(id)
        }
    }
    return moved
}
const wire = (state, mapId, id) => {
    const { claims, ...obj } = worldView(state)[`${mapId}:${id}`]
    return obj
}
// Follows one changed mechanism through every rule that names it, then through
// the targets it moved. Returns the moved objects for the client.
export function applyVirtualStateSync(tables, state, mapId, changedId, now) {
    const rules = syncRules(tables, mapId),
        moved = new Set(),
        queue = [changedId]
    for (let turn = 0; queue.length && turn < 256; turn++) {
        const id = queue.shift(),
            related = rules.filter((rule) => [...rule.and, ...rule.or].some((term) => term.id === id))
        for (const target of applyRules(tables, state, mapId, now, related, () => true)) {
            moved.add(target)
            queue.push(target)
        }
    }
    return [...moved].map((id) => wire(state, mapId, id))
}
// Mechanisms switched on before the server followed the rules cannot be used
// again. Fill in only target states that were never set.
export function repairWorldVirtualStates(tables, state, mapId, now) {
    const rules = syncRules(tables, mapId)
    if (!rules.length || !worldView(state)) return false
    let changed = false
    for (let pass = 0; pass < 8; pass++) {
        if (!applyRules(tables, state, mapId, now, rules, (old, mask) => (old & mask) === 0).length) break
        changed = true
    }
    return changed
}
