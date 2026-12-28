// A general memory tick previously reused the arena fork and manufactured
// multiCampaign:{} when no campaign existed. An initialized run is never an
// empty object. Repair only that exact artifact; partial nonempty state and
// an arena/shared run must remain visible to their normal admission checks.
export function repairEmptyCampaignRuntime(state) {
    const run = state.multiCampaign
    if (
        !run ||
        typeof run !== 'object' ||
        Array.isArray(run) ||
        Object.keys(run).length !== 0 ||
        state.combat?.npcDuel ||
        state.sharedTeamRun
    )
        return false
    delete state.multiCampaign
    return true
}
