import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

// A vehicle is unique per definition and player. The middle 24 bits hold
// the definition, not a sequence. 6592 and 10006 must name the same actor.
export function vehicleGuid(owner, id) {
    ensure(
        Number.isInteger(owner) && owner > 0 && owner <= 0xffffffff && Number.isInteger(id) && id > 0 && id <= 0xffffff,
        'Invalid vehicle owner or configuration ID',
        ErrorCode.GameConfig,
    )
    return ((32n << 56n) | (BigInt(id) << 32n) | BigInt(owner)).toString()
}

// Older local grants used a running number for the low word. Previous
// imports also kept the original owner's ID. Only match known owned rows.
export function vehicleGuidChanges(vehicles, owner) {
    let changes
    for (const vehicle of vehicles ?? []) {
        const id = vehicle.guid
        const target = vehicleGuid(owner, vehicle.conf_id)
        if (target === id) continue
        ensure(
            typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) >> 32n === BigInt(target) >> 32n,
            'Vehicle identity does not match the saved configuration',
            ErrorCode.GameConfig,
        )
        changes ??= new Map()
        ensure(!changes.has(id), 'Duplicate vehicle identity', ErrorCode.GameConfig)
        changes.set(id, target)
    }
    return changes
}

export function restoreVehicleGuids(state) {
    if (!state.vehicles?.length) return
    const changes = vehicleGuidChanges(state.vehicles, state.player.basic_info.id)
    if (!changes) return
    state.vehicles = state.vehicles.map((row) =>
        changes.has(row.guid) ? { ...row, guid: changes.get(row.guid) } : row,
    )
    for (const key of ['mountRideId', 'mountLastRideId', 'mountLastFlyRideId']) {
        if (changes.has(state[key])) state[key] = changes.get(state[key])
    }
    const world = state.world
    if (changes.has(world.mount)) world.mount = changes.get(world.mount)
    if (world.status === 1 && changes.has(world.status_arg)) world.status_arg = changes.get(world.status_arg)
    state.vehicleRevision = (state.vehicleRevision ?? 0) + 1
}
