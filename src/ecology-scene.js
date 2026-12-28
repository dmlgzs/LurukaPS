import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readDraftField } from './dirty-rows.js'

const deleted = (ids) => ({ event_data: [], del_event: ids, group_data: [], del_group: [] })
function transitionScope(state) {
    const transition = state.world.scene_transition
    return transition &&
        state.world.client_loaded === false &&
        transition.to_map_id === state.world.map_id &&
        transition.from_map_id !== transition.to_map_id
        ? transition
        : null
}

// Retire client visibility before CutWorld. Preserve progress, rewards and
// selected templates so returning to the source world does not reroll them.
export function retireDepartedEcology(c) {
    const visible = readDraftField(c.state, 'ecology')?.visible
    if (!visible?.some((id) => c.tables.find('world_eep', id)?.worldMapID !== c.state.world.map_id)) return
    const ecology = c.state.ecology
    if (!ecology?.visible?.length) return
    const removed = [],
        remaining = [],
        transition = transitionScope(c.state),
        retired = []
    for (const id of ecology.visible) {
        const row = c.tables.find('world_eep', id)
        if (row?.worldMapID === c.state.world.map_id) {
            remaining.push(id)
            continue
        }
        removed.push(id)
        if (transition && row?.worldMapID === transition.from_map_id && ecology.events?.[id]?.id === id)
            retired.push(id)
    }
    if (!removed.length) return
    if (retired.length) transition.ecology_ids = [...new Set([...(transition.ecology_ids ?? []), ...retired])]
    c.state.ecology = { ...ecology, visible: remaining }
    delete c.state.ecology.next_group_at
    c.push('CSProtoWorldEcologySync', deleted(removed))
}

export function discardDepartedEcologyStep(c, request) {
    const transition = transitionScope(c.state)
    if (!transition?.ecology_ids?.includes(request.id)) return false
    const row = c.tables.find('world_eep', request.id)
    if (row?.worldMapID !== transition.from_map_id || c.state.ecology?.events?.[request.id]?.id !== request.id)
        return false
    const step = request.step ?? 0
    ensure(
        Number.isSafeInteger(step) && step >= 0 && step <= 0xffffffff,
        'Invalid departed ecology step',
        ErrorCode.WorldInvalidEcology,
    )
    // EEPProcess.Start executes an action then reports its step. A report can
    // cross the accepted scene transfer; it is never evidence of destination
    // progress or permission to claim source-world rewards.
    c.pushBefore('CSProtoWorldEcologySync', deleted([request.id]))
    return true
}
