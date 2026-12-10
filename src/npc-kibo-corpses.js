import { arenaContext, arenaMillis } from './npc-kibo-time.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const durations = new WeakMap()
export function arenaCorpseRetireAt(tables, actor, nowMs) {
    let cache = durations.get(tables)
    if (!cache) durations.set(tables, (cache = new Map()))
    if (!cache.has(actor.config_id)) {
        const pet = tables.find('pet', actor.config_id),
            unit = tables.find('unit', pet?.unitId),
            ms = Math.round(unit?.corpseTime * 1000)
        ensure(Number.isSafeInteger(ms) && ms >= 0, 'Arena corpse duration unavailable', ErrorCode.GameConfig)
        cache.set(actor.config_id, ms)
    }
    const at = nowMs + cache.get(actor.config_id)
    ensure(Number.isSafeInteger(at), 'Arena corpse deadline exceeds numeric range', ErrorCode.GameConfig)
    return at
}

export function arenaCorpseDeadline(state) {
    const run = state.combat?.npcDuel
    if (
        !run ||
        run.map_id !== state.world.map_id ||
        run.entities_sent === false ||
        state.kiboDuelLoadingCompleteAt === undefined
    )
        return Infinity
    return Math.min(Infinity, ...Object.values(run.corpse_retire_at ?? {}))
}

export function rearmArenaCorpses(c) {
    const run = c.state.combat.npcDuel
    if (!run.corpses_awaiting_load) return
    const deadlines = {}
    for (const actor of Object.values(run.actors))
        if (Object.hasOwn(run.dead, actor.uuid) && c.state.combat.entities[actor.uuid]?.hp === 0)
            deadlines[actor.uuid] = arenaCorpseRetireAt(c.tables, actor, arenaMillis(c))
    c.state.combat.npcDuel = { ...run, corpses_awaiting_load: false, corpse_retire_at: deadlines }
}

export function retireArenaCorpses(c) {
    c = arenaContext(c)
    const run = c.state.combat.npcDuel,
        now = arenaMillis(c)
    if (arenaCorpseDeadline(c.state) > now) return
    const pending = { ...run.corpse_retire_at },
        retired = { ...run.aoi_retired },
        ids = []
    for (const [uuid, at] of Object.entries(pending)) {
        if (at > now) continue
        delete pending[uuid]
        if (!retired[uuid] && Object.hasOwn(run.dead, uuid) && c.state.combat.entities[uuid]?.hp === 0) {
            ids.push({ agent_uid: uuid })
            retired[uuid] = true
        }
    }
    if (ids.length) {
        c.pushBefore('SCProtoBatchControlOwnerChangeNtf', { del_data: ids })
        c.pushBefore('SCProtoBatchObjDisappearNtf', { obj: ids })
    }
    c.state.combat.npcDuel = { ...run, corpse_retire_at: pending, aoi_retired: retired }
}
