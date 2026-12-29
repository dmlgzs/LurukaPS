import { readDraftField } from './dirty-rows.js'
// Server-known effective formation scope, shared by actor and medicine users.
// `borrow` is for callers that only read the result.
export function effectiveFormationManager(state, borrow = false) {
    const type =
        state.abyssRun && state.abyssRun.map_id === state.world.map_id
            ? 7
            : state.cultTrial && state.cultTrial.map_id === state.world.map_id
              ? 8
              : 1
    const managers = borrow ? readDraftField(state.player, 'group_mgrs') : state.player.group_mgrs
    return managers.find((manager) => manager.type === type)
}

// 11059 confirms an existing switch. Only an acknowledgement for the current
// hero is reusable, including when an edit keeps that hero in another slot.
export function reconcileControlReady(state) {
    if (!state.world.control_ready) return
    const manager = effectiveFormationManager(state, true)
    const current = manager?.groups.find((g) => g.id === manager.cur_group)
    if (state.world.control_ready !== current?.control) delete state.world.control_ready
}
