import { arenaTiming, advanceArenaEnergy, publishArenaEnergy } from './npc-kibo-clock.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const catalogues = new WeakMap()
function refunds(tables, duelId) {
    let catalogue = catalogues.get(tables)
    if (!catalogue) {
        catalogue = new Map()
        catalogues.set(tables, catalogue)
    }
    if (!catalogue.has(duelId)) {
        const duel = tables.find('kibo_duel', duelId)
        const values = { 1: duel?.PlayerCost, 2: duel?.NpcCost }
        ensure(
            Object.values(values).every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0),
            'Arena death action-point refund configuration unavailable',
            ErrorCode.GameConfig,
        )
        catalogue.set(duelId, Object.freeze(values))
    }
    return catalogue.get(duelId)
}

// The caller supplies newly accepted deaths only, guarded by run.dead. Refund
// the victim's camp once; this is separate from killer rewards and guide cost.
export function refundArenaDeathPoints(c, deaths) {
    advanceArenaEnergy(c)
    const run = c.state.combat.npcDuel,
        amounts = refunds(c.tables, run.duel_id),
        max = arenaTiming(c.tables, run.duel_id).max,
        energy = { ...run.energy }
    let ownChanged = false
    for (const uuid of deaths) {
        const camp = run.actors[uuid].camp,
            previous = energy[camp]
        const points = Math.min(max, previous.points + amounts[camp] * 100)
        energy[camp] = { ...previous, points }
        if (camp === 1 && points !== previous.points) ownChanged = true
    }
    c.state.combat.npcDuel = { ...run, energy }
    //11814 always describes the local player's points, never the NPC's pool.
    if (ownChanged) publishArenaEnergy(c)
}
