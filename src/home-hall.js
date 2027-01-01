import { editStatePath } from './borrowed-state.js'
import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure, GameError } from './handlers/common.js'
import { homeCondition } from './home-grid.js'
import { homePayload, refreshAutoBuildShortcut } from './home.js'
import { tableExportManifest } from './table-source.js'

// Floor 1, furniture 2, wall 4 and ceiling 8 share one table column.
const INDOOR = 2,
    ADD = 1,
    UPDATE = 2,
    DELETE = 3,
    MAX = 0xffffffff
const numbers = (text) =>
    String(text ?? '')
        .split('|')
        .filter(Boolean)
        .map(Number)

// The 1.0 export has neither the hall nor its furniture.
const models = new WeakMap()
function hallModel(tables) {
    if (models.has(tables)) return models.get(tables)
    const names = tableExportManifest(tables)?.names
    let model = null
    if (!names || names.has('home_grade_attribute')) {
        const [hall, ...others] = tables.get('home_grade_attribute') ?? []
        if (hall) {
            const objects = new Map(tables.get('home_object').map((row) => [row.id, row])),
                zones = new Map(tables.get('home_decoration_attribute').map((row) => [row.id, numbers(row.zonetype)])),
                items = new Map()
            for (const row of tables.get('home_building')) {
                const cost = objects.get(row.objId)?.loadCost
                if (numbers(row.place).includes(INDOOR) && zones.has(row.id))
                    items.set(row.id, { cost, zones: zones.get(row.id) })
            }
            const layout = tables.get(hall.decorblueprint).map((row) => ({
                config: row.homebuildingid,
                zone: row.zoneid,
                position: numbers(row.position),
                rotation: numbers(row.rotation),
            }))
            const spaces = numbers(hall.space)
            if (
                others.length ||
                spaces.length !== 1 ||
                !(hall.outsideTotalLoad > 0) ||
                !layout.every(
                    (row) =>
                        items.get(row.config)?.zones.includes(row.zone) &&
                        row.position.length === 3 &&
                        row.rotation.length === 4,
                )
            )
                console.warn('[home-hall] ' + JSON.stringify({ reason: 'unsupported hall configuration' }))
            else
                model = {
                    id: hall.id,
                    condition: hall.unlockCondition,
                    space: spaces[0],
                    limit: hall.outsideTotalLoad,
                    items,
                    layout,
                }
        }
    }
    models.set(tables, model)
    return model
}

const hallOf = (state) => readDraftField(state, 'homeHall')
const edit = (state) => (state.homeHall = structuredClone(hallOf(state)))
const loadOf = (model, hall) => hall.objects.reduce((sum, row) => sum + (model.items.get(row.config)?.cost ?? 0), 0)

// One stock serves both areas, so every indoor object holds one used item.
function editStock(state) {
    const home = editStatePath(state, ['home'])
    home.inventory = home.inventory.map((row) => ({ ...row }))
    const rows = new Map(home.inventory.map((row) => [row.build_id, row]))
    return {
        home,
        rows,
        take(id) {
            const row = rows.get(id)
            if (!row?.unlock || row.used_num >= row.total_num) return false
            row.used_num++
            return true
        },
        release(id) {
            const row = rows.get(id)
            ensure(row?.used_num > 0, 'Indoor furniture stock is inconsistent', ErrorCode.GameConfig)
            row.used_num--
        },
    }
}
function commit(c, hall, stock, touched) {
    const places = (id) => numbers(c.tables.find('home_building', id)?.place)
    for (const id of touched) if (places(id).includes(1)) refreshAutoBuildShortcut(stock.home, id)
    c.state.homeHall = hall
    c.state.homeRevision = (c.state.homeRevision || 0) + 1
}
function layOut(model, hall, stock) {
    let load = loadOf(model, hall)
    for (const row of model.layout) {
        const { cost } = model.items.get(row.config)
        if (load + cost > model.limit || !stock.take(row.config)) continue
        load += cost
        hall.objects.push({ guid: hall.next++, ...structuredClone(row), parent: 0 })
    }
}

const wire = (model) => (row) => ({
    server_guid: String(row.guid),
    config_id: row.config,
    space_id: model.space,
    zone_id: row.zone,
    parent_id: String(row.parent),
    position: { x: row.position[0], y: row.position[1], z: row.position[2] },
    rotation: { x: row.rotation[0], y: row.rotation[1], z: row.rotation[2], w: row.rotation[3] },
})
function syncMessage(model, state, hall, info, full) {
    return {
        hall_space_info: [{ space_id: model.space, ...info }],
        is_full: full,
        player_guid: Number(readDraftField(state, 'player').basic_info.id),
        use_hall_id: model.id,
        current_load: String(loadOf(model, hall)),
    }
}
// A full sync replaces the client's list and drops its unconfirmed changes.
export function homeHallSnapshot(tables, state) {
    const model = hallModel(tables),
        hall = model && hallOf(state)
    if (!hall) return undefined
    return syncMessage(model, state, hall, { home_hall_objects: hall.objects.map(wire(model)) }, true)
}

const unlocked = (model, state) => !!readDraftField(state, 'home') && homeCondition(model.condition, state)
// Read-only. The timer asks this on every tick.
export function homeHallDue(tables, state) {
    const model = hallModel(tables)
    return !!model && !state.sharedTeamRun && !hallOf(state) && unlocked(model, state)
}
export function refreshHomeHall(c) {
    const { tables, state } = c
    if (!homeHallDue(tables, state)) return false
    const model = hallModel(tables),
        stock = editStock(state),
        hall = { version: 1, next: 1, objects: [] },
        wanted = new Map(),
        outdoors = new Map()
    for (const { config } of model.layout) wanted.set(config, (wanted.get(config) ?? 0) + 1)
    for (const { build_id } of stock.home.builds) outdoors.set(build_id, (outdoors.get(build_id) ?? 0) + 1)
    // An imported 1.1 account already owns a hall: its stock is complete, or
    // counts furniture in use that stands nowhere in the building area.
    let owned = [...wanted].every(([id, count]) => (stock.rows.get(id)?.total_num ?? 0) >= count)
    for (const id of model.items.keys()) {
        const row = stock.rows.get(id),
            placed = outdoors.get(id) ?? 0
        if (!row || row.used_num <= placed) continue
        owned = true
        row.used_num = placed
    }
    if (!owned)
        for (const [id, count] of wanted) {
            const row = stock.rows.get(id)
            if (row) Object.assign(row, { total_num: row.total_num + count, unlock: true })
            else {
                const added = { build_id: id, total_num: count, used_num: 0, unlock: true }
                stock.home.inventory.push(added)
                stock.rows.set(id, added)
            }
        }
    layOut(model, hall, stock)
    commit(c, hall, stock, [])
    c.push('CSProtoHomeSync', homePayload(tables, state))
    c.push('SCProtoHomeHallSync', homeHallSnapshot(tables, state))
    return true
}

function requireEditing(c, spaceId) {
    const model = hallModel(c.tables),
        hall = model && hallOf(c.state)
    ensure(hall, 'The main house is not available', ErrorCode.HomeHallOperateInvalid)
    ensure(hall.editing === c.combatSessionId, 'Edit mode is required', ErrorCode.HomeHallEditModeRequired)
    ensure(
        spaceId === undefined || spaceId === model.space,
        'Unknown main house space',
        ErrorCode.HomeHallEditSpaceInvalid,
    )
    return { model, hall: edit(c.state) }
}
// Edit mode belongs to this connection; a new login starts outside it.
export function setHomeHallEditMode(c, { operate_type }) {
    ensure([1, 2].includes(operate_type), 'Unknown edit mode change', ErrorCode.HomeHallOperateTypeInvalid)
    const model = hallModel(c.tables)
    ensure(model && hallOf(c.state), 'The main house is not available', ErrorCode.HomeHallOperateInvalid)
    const hall = edit(c.state)
    if (operate_type === 1) hall.editing = c.combatSessionId
    else delete hall.editing
    return { success: true }
}

const vector = (value, axes) => {
    const result = axes.map((axis) => value?.[axis] ?? 0)
    ensure(result.every(Number.isFinite), 'Invalid furniture transform', ErrorCode.HomeHallOperateInvalid)
    return result
}
function placement(model, hall, request, row) {
    const config = request.config_id,
        item = model.items.get(config),
        zone = request.zone_id,
        parent = Number(request.parent_id ?? 0)
    ensure(
        item?.zones.includes(zone) && (!row || row.config === config),
        'Furniture cannot stand on this surface',
        ErrorCode.HomeHallOperateInvalid,
    )
    ensure(request.space_id === model.space, 'Unknown main house space', ErrorCode.HomeHallEditSpaceInvalid)
    ensure(item.cost > 0, 'Furniture load is not configured', ErrorCode.HomeHallLoadConfigInvalid)
    for (let id = parent, left = hall.objects.length; id; left--) {
        const next = hall.objects.find((entry) => entry.guid === id)
        ensure(next, 'Parent furniture does not exist', ErrorCode.HomeHallObjectNotFound)
        ensure(next !== row && left > 0, 'Furniture cannot stand on itself', ErrorCode.HomeHallOperateInvalid)
        id = next.parent
    }
    const rotation = vector(request.rotation, ['x', 'y', 'z', 'w'])
    ensure(rotation.some(Boolean), 'Invalid furniture rotation', ErrorCode.HomeHallOperateInvalid)
    return { config, zone, parent, position: vector(request.position, ['x', 'y', 'z']), rotation }
}
const find = (hall, guid) => {
    const row = hall.objects.find((entry) => entry.guid === Number(guid))
    ensure(row, 'Furniture does not exist', ErrorCode.HomeHallObjectNotFound)
    return row
}
function operate(c, { operate_type, objects, custom_no }) {
    const { model, hall } = requireEditing(c)
    ensure(objects?.length && objects.length <= 300, 'No furniture is selected', ErrorCode.HomeHallOperateInvalid)
    const changed = [],
        removed = new Set(),
        touched = new Set()
    let stock
    if (operate_type === ADD) {
        stock = editStock(c.state)
        let load = loadOf(model, hall)
        for (const request of objects) {
            const row = { guid: hall.next++, ...placement(model, hall, request) }
            ensure(row.guid <= MAX, 'Furniture identities are exhausted', ErrorCode.HomeHallOperateInvalid)
            load += model.items.get(row.config).cost
            ensure(load <= model.limit, 'Main house load limit reached', ErrorCode.HomeHallLoadLimit)
            ensure(stock.take(row.config), 'No furniture in stock', ErrorCode.HomeHallOperateInvalid)
            hall.objects.push(row)
            changed.push(row)
            touched.add(row.config)
        }
    } else if (operate_type === UPDATE)
        for (const request of objects) {
            const row = find(hall, request.server_guid)
            Object.assign(row, placement(model, hall, request, row))
            changed.push(row)
        }
    else {
        ensure(operate_type === DELETE, 'Unknown furniture operation', ErrorCode.HomeHallOperateTypeInvalid)
        stock = editStock(c.state)
        for (const request of objects) removed.add(find(hall, request.server_guid).guid)
        // Only the parent is sent, but the client waits for its whole family.
        for (let size = 0; size !== removed.size;) {
            size = removed.size
            for (const row of hall.objects) if (removed.has(row.parent)) removed.add(row.guid)
        }
        for (const row of hall.objects)
            if (removed.has(row.guid)) {
                stock.release(row.config)
                touched.add(row.config)
            }
        hall.objects = hall.objects.filter((row) => !removed.has(row.guid))
    }
    return () => {
        if (touched.size) commit(c, hall, stock, touched)
        else c.state.homeHall = hall
        c.pushBefore(
            'SCProtoHomeHallSync',
            syncMessage(
                model,
                c.state,
                hall,
                {
                    del_home_hall_objects: [...removed].map(String),
                    home_hall_custom_nos: changed.map(() => custom_no ?? 0),
                    home_hall_objects: changed.map(wire(model)),
                },
                false,
            ),
        )
    }
}
// The client matches a refusal by the reply's operation type, which a bare
// error response does not carry. Answer normally and restore the real layout.
export function operateHomeHall(c, request) {
    const { operate_type } = request,
        hall = hallOf(c.state),
        inventory = c.state.home?.inventory
    try {
        operate(c, request)()
        return { operate_type, err_code: 0 }
    } catch (error) {
        if (!(error instanceof GameError) || !hall) throw error
        c.state.homeHall = hall
        editStatePath(c.state, ['home']).inventory = inventory
        c.pushBefore('SCProtoHomeHallSync', homeHallSnapshot(c.tables, c.state))
        return { operate_type, err_code: error.code }
    }
}

function empty(hall, stock) {
    const touched = new Set()
    for (const row of hall.objects) {
        stock.release(row.config)
        touched.add(row.config)
    }
    hall.objects = []
    return touched
}
function replaceLayout(c, { space_id }, restore) {
    const { model, hall } = requireEditing(c, space_id),
        stock = editStock(c.state),
        touched = empty(hall, stock)
    if (restore) {
        ensure(model.layout.length, 'The default layout is empty', ErrorCode.HomeHallResetNotPos)
        layOut(model, hall, stock)
        for (const row of hall.objects) touched.add(row.config)
    }
    commit(c, hall, stock, touched)
    c.pushBefore('SCProtoHomeHallSync', homeHallSnapshot(c.tables, c.state))
    return { err_code: 0 }
}
export const clearHomeHall = (c, request) => replaceLayout(c, request, false)
export const resetHomeHall = (c, request) => replaceLayout(c, request, true)

export function registerHomeHall(on) {
    on('HomeHallOperate', operateHomeHall)
    on('HomeHallClear', clearHomeHall)
    on('HomeHallReset', resetHomeHall)
    on('HomeHallEditMode', setHomeHallEditMode)
}
