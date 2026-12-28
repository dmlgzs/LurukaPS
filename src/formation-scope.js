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
