import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { currentWorldPointCatalogue } from './world-point-catalogue.js'

export { currentWorldPointCatalogue as currentGmWorldPoints } from './world-point-catalogue.js'
const uint = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff

export function unlockCurrentGmWorldPoints(tables, state) {
    const catalogue = currentWorldPointCatalogue(tables)
    const previous = state.world?.points
    ensure(
        state.world && Array.isArray(previous) && previous.every(uint),
        'GM unlocked point state malformed',
        ErrorCode.GameConfig,
    )
    const owned = new Set(previous)
    const added = catalogue.pointIds.filter((id) => !owned.has(id))
    const points = [...new Set([...previous, ...added])].sort((a, b) => a - b)
    // GM caller owns explicit 9105 delivery; do not mark natural world-object
    // completion, grant rewards or increment reward-producer sync revisions.
    state.world.points = points
    return { added, points }
}
