import { ErrorCode } from './error-codes.js'
import { movementCostIds, specialAttributes } from './battle-attribute-units.js'
import { ensure } from './handlers/common.js'
import { repairMountSelection, mountSelection, requireWheelSlotEditable } from './mounts.js'
import { readDraftField } from './dirty-rows.js'
import { requirePlayerOutOfBattle } from './player-battle-state.js'

const uint = (n) => Number.isInteger(n) && n > 0 && n <= 0xffffffff
const validGuid = (id) => typeof id === 'string' && /^[1-9]\d*$/.test(id) && BigInt(id) < 1n << 64n
const slots = 8 // Current mountManager.lua maxRouletteCount; vehicle and Kibo wheels are separate.

export function vehicleDefinition(tables, id) {
    const row = tables.find('vehicle', id)
    ensure(row, 'Vehicle configuration is unavailable', ErrorCode.GameConfig)
    ensure(
        uint(row.unitId) && tables.find('unit', row.unitId) && tables.find('template_value', row.baseAttributeId),
        'Vehicle model or base attributes are unavailable',
        ErrorCode.GameConfig,
    )
    return row
}

export function vehicleSnapshot(tables, state) {
    const vehicles = readDraftField(state, 'vehicles') ?? []
    ensure(Array.isArray(vehicles), 'Invalid vehicle ownership state', ErrorCode.GameConfig)
    const identities = new Set(),
        definitions = new Set(),
        occupied = new Set()
    for (const vehicle of vehicles) {
        vehicleDefinition(tables, vehicle.conf_id)
        ensure(
            validGuid(vehicle.guid) &&
                BigInt(vehicle.guid) >> 56n === 32n &&
                !identities.has(vehicle.guid) &&
                !definitions.has(vehicle.conf_id) &&
                Number.isInteger(vehicle.roulette_pos) &&
                vehicle.roulette_pos >= 0 &&
                vehicle.roulette_pos <= slots &&
                (!vehicle.roulette_pos || !occupied.has(vehicle.roulette_pos)) &&
                uint(vehicle.speed),
            'Invalid vehicle ownership or roulette state',
            ErrorCode.GameConfig,
        )
        identities.add(vehicle.guid)
        definitions.add(vehicle.conf_id)
        if (vehicle.roulette_pos) occupied.add(vehicle.roulette_pos)
    }
    return {
        owned_vehicles: vehicles.map((vehicle) => ({ ...vehicle })),
    }
}

export function grantVehicle(tables, state, id) {
    vehicleDefinition(tables, id)
    const owned = vehicleSnapshot(tables, state).owned_vehicles
    if (owned.some((vehicle) => vehicle.conf_id === id)) return null
    const sequence = state.nextVehicleGuid ?? 1
    ensure(uint(sequence), 'Vehicle identity sequence is exhausted', ErrorCode.GameConfig)
    const guid = ((32n << 56n) | (BigInt(id) << 32n) | BigInt(sequence)).toString()
    ensure(!owned.some((vehicle) => vehicle.guid === guid), 'Vehicle identity collision', ErrorCode.GameConfig)
    // Local neutral ratio: the current IL stores speed but GetVehicleShowSpeed
    // uses template attribute 35 instead. No official backend speed roll is known.
    const vehicle = { guid, conf_id: id, roulette_pos: 0, speed: 10000 }
    state.vehicles = [...owned, vehicle]
    state.nextVehicleGuid = sequence + 1
    state.vehicleRevision = (state.vehicleRevision ?? 0) + 1
    return vehicle
}

export function ownedVehicle(tables, state, guid) {
    const vehicle = (state.vehicles ?? []).find((entry) => entry.guid === String(guid))
    ensure(vehicle, 'Vehicle is not owned', ErrorCode.VehicleNotOwned)
    vehicleDefinition(tables, vehicle.conf_id)
    return vehicle
}

// VehicleData.RefreshAttributes reads every module. The two fixed-speed
// vehicles in the official login carry both speed and base, in that order.
const templateModules = new WeakMap()
function vehicleModules(tables, row) {
    const template = tables.find('template_value', row.baseAttributeId)
    const costs = movementCostIds(tables.get('battle_info'))
    const saved = templateModules.get(template)
    if (saved && saved.source === template.baseAttribute && saved.costs === costs) return saved.modules

    const base = new Map()
    for (const pair of String(template.baseAttribute).split('|')) {
        if (!pair) continue
        const [key, value, ...rest] = pair.split('#')
        const id = Number(key),
            amount = Number(value)
        const scaled = specialAttributes.has(id) || costs.includes(id) ? Math.round(amount * 10000) : Math.trunc(amount)
        ensure(
            !rest.length && uint(id) && value?.trim() && Number.isSafeInteger(scaled) && !base.has(id),
            'Invalid or duplicate vehicle base attribute',
            ErrorCode.GameConfig,
        )
        base.set(id, scaled)
    }
    const walk = base.get(35),
        factor = base.get(36)
    ensure(
        uint(walk) && uint(factor) && Number.isSafeInteger(walk * factor),
        'Invalid vehicle speed template',
        ErrorCode.GameConfig,
    )
    // 500930: 55000 * 66000 / 10000 = 363000. Retain both original
    // values in module 4; module 6 supplies the derived movement pair.
    const speed = new Map([
        [36, Math.trunc((walk * factor) / 10000)],
        [35, walk],
    ])
    const modules = Object.freeze([vehicleModule(6, speed), vehicleModule(4, base)])
    templateModules.set(template, { source: template.baseAttribute, costs, modules })
    return modules
}

function vehicleModule(module_type, values) {
    const attrs = Array.from(values, ([attr_id, value]) => Object.freeze({ attr_id, attr_val: String(value) }))
    const sub = Object.freeze({ sub_module_id: 0, attrs: Object.freeze({ attrs: Object.freeze(attrs) }) })
    return Object.freeze({ module_type, sub_modules: Object.freeze([sub]) })
}

export function vehicleBattleAttributes(tables, state) {
    return vehicleSnapshot(tables, state).owned_vehicles.map((vehicle) => ({
        hero_guid: vehicle.guid,
        hero_conf_id: vehicle.conf_id,
        type: 32,
        modules: vehicleModules(tables, tables.find('vehicle', vehicle.conf_id)),
    }))
}

export function registerVehicles(on) {
    function publishWheel(c, changed) {
        c.state.vehicleRevision = (c.state.vehicleRevision ?? 0) + 1
        c.vehicleWheelEdit = changed
        if (repairMountSelection(c.tables, c.state)) c.pushBefore('CSProtoRideMountInfo', mountSelection(c.state))
    }
    on('SetVehicleRoulettePos', (c, r) => {
        requirePlayerOutOfBattle(c, 1018)
        vehicleSnapshot(c.tables, c.state)
        const vehicle = ownedVehicle(c.tables, c.state, r.guid),
            pos = r.pos ?? 0
        ensure(
            Number.isInteger(pos) && pos > 0 && pos <= slots,
            'Invalid vehicle roulette slot',
            ErrorCode.VehicleRoulettePosLimit,
        )
        // The current edit page sends the selected occupied slot directly;
        // as with the Kibo wheel, assigning a new member replaces its occupant.
        if (vehicle.roulette_pos === pos) return {}
        const previous = c.state.vehicles.find((entry) => entry.roulette_pos === pos)
        requireWheelSlotEditable(c.state, previous)
        if (vehicle.roulette_pos) requireWheelSlotEditable(c.state, vehicle)
        if (previous) previous.roulette_pos = 0
        vehicle.roulette_pos = pos
        publishWheel(c, previous ? [previous, vehicle] : [vehicle])
        return {}
    })
    on('RemoveVehicleRoulettePos', (c, r) => {
        requirePlayerOutOfBattle(c, 1018)
        vehicleSnapshot(c.tables, c.state)
        const pos = r.u32 ?? 0
        ensure(
            Number.isInteger(pos) && pos > 0 && pos <= slots,
            'Invalid vehicle roulette slot',
            ErrorCode.VehicleRoulettePosLimit,
        )
        const vehicle = (c.state.vehicles ?? []).find((entry) => entry.roulette_pos === pos)
        ensure(vehicle, 'Vehicle roulette slot is empty', ErrorCode.VehicleNotInRoulette)
        requireWheelSlotEditable(c.state, vehicle)
        vehicle.roulette_pos = 0
        publishWheel(c, [vehicle])
        return {}
    })
}
