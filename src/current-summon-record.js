function scope(c) {
    const battle = c.state.combat
    return c.combatSessionId && battle?.map_id === c.state.world.map_id && battle.summonSession === c.combatSessionId
        ? battle
        : null
}
function sameCampaign(c, battle, row) {
    const campaign = c.state.storyCampaign
    if (
        row.campaign_instance !== undefined &&
        (campaign?.status !== 2 || campaign.map_id !== battle.map_id || campaign.instance_id !== row.campaign_instance)
    )
        return false
    return !(
        campaign?.status === 2 &&
        campaign.map_id === battle.map_id &&
        row.campaign_instance !== campaign.instance_id
    )
}
function identity(battle, id, row) {
    const request = battle.summonRequests?.[row.request_key]
    return (
        row.unit_id === id &&
        request &&
        !request.removed &&
        request.unit_id === id &&
        request.owner_id === row.owner_id &&
        request.config_id === row.config_id &&
        request.summon_type === row.summon_type &&
        row.battle_index === row.request_key &&
        (request.skill_id ?? 0) === (row.info?.skill_id ?? 0) &&
        row.info?.unit_id === id &&
        row.info.config_id === row.config_id &&
        row.info.summon_type === row.summon_type
    )
}

// Shared registration proof, distinct from damage ownership. A presentation
// may target an ownerless accepted carrier, while damage needs a creator chain.
export function currentSummonRecord(c, id) {
    const battle = scope(c),
        row = battle?.summons?.[id]
    return row && !row.removal_reason && sameCampaign(c, battle, row) && identity(battle, id, row) ? row : null
}

export function summonPresentationStatus(c, id) {
    const battle = scope(c)
    if (!battle) return 'unavailable'
    const row = battle.summons?.[id]
    if (row) {
        if (!sameCampaign(c, battle, row)) return 'unavailable'
        if (row.removal_reason) return 'removed'
        return identity(battle, id, row) ? 'active' : 'damaged'
    }
    // RemoveSummon retires the live record immediately; PresentationService
    // batches visual messages until its update. Known retired targets are a
    // discard-only receipt, never authority to relay or reconstruct an actor.
    let inspected = 0
    for (const key in battle.summonRequests ?? {}) {
        if (!Object.hasOwn(battle.summonRequests, key)) continue
        if (++inspected > 1024) return 'damaged'
        const request = battle.summonRequests[key]
        if (request?.unit_id === id && request.removed === true) return 'removed'
    }
    return 'unavailable'
}
