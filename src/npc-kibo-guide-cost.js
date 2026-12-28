import data from '../configs/npc-arena-guide-cost.json' with { type: 'json' }
import { guideGroupComplete } from './guide-progress.js'
import { arenaContext, arenaMillis, secondsToArenaMs } from './npc-kibo-time.js'
import { advanceArenaEnergy, arenaTiming, publishArenaEnergy } from './npc-kibo-clock.js'
import { evaluateArenaFormula } from './npc-kibo-formulas.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const catalogs = new WeakMap(),
    warned = new Set()
function bindings(tables, duelId) {
    let cache = catalogs.get(tables)
    if (!cache) catalogs.set(tables, (cache = new Map()))
    if (!cache.has(duelId)) {
        const result = new Map()
        for (const path of String(tables.find('kibo_duel', duelId)?.guideFsmPath ?? '').split('|'))
            for (const row of data.bindings[path] ?? []) {
                const list = result.get(row.config_id) ?? []
                list.push({ ...row, key: `${path}:${row.node}:${row.config_id}` })
                result.set(row.config_id, list)
            }
        cache.set(duelId, result)
    }
    return cache.get(duelId)
}

export function recordArenaGuideCost(c, event) {
    const spec = data.elements[event.buff?.cfg_id]
    if (!spec || event.op !== 1) return
    c = arenaContext(c)
    const run = c.state.combat?.npcDuel
    if (!run || run.result || run.map_id !== c.state.world.map_id || c.state.multiCampaign?.arena_status !== 4) return
    const player = ((24n << 56n) | BigInt(c.state.player.basic_info.id)).toString(),
        verify = event.verify_info,
        buff = event.buff,
        matchingActor = ['attacker_id', 'executor_id', 'source_id', 'creator_id'].every(
            (key) => String(buff[key]) === player,
        )
    const sources = bindings(c.tables, run.duel_id).get(buff.cfg_id) ?? [],
        actors = Object.values(run.actors),
        candidates = sources.filter((row) => {
            const r = row.requirements,
                matches = (target, member) =>
                    actors.some(
                        (actor) =>
                            actor.camp === target.camp && actor.config_id === target.config && member[actor.uuid],
                    )
            return (
                r.guides.every((id) => guideGroupComplete(c.state, id)) &&
                r.dead.every((target) => matches(target, run.dead)) &&
                r.summoned.every((target) => matches(target, run.ever_summoned ?? {})) &&
                arenaMillis(c) - secondsToArenaMs(run.regular_started_at) >= r.minimum_ms &&
                (r.npc_control === 1
                    ? run.ai_control?.[0] === 1 || run.ai_control?.[1] === 1
                    : run.ai_control?.[0] !== 1 && run.ai_control?.[1] !== 1)
            )
        })
    if (
        event.tar_id !== player ||
        !matchingActor ||
        verify?.source_type !== data.verify.source_type ||
        String(verify?.source_id) !== data.verify.source_id ||
        String(verify?.related_index ?? '0') !== '0' ||
        String(event.parentUniqueId ?? '0') !== '0' ||
        String(buff.source_behavior_id ?? '0') !== '0' ||
        Number(verify?.op_time ?? 0) < secondsToArenaMs(Number(run.start_time)) ||
        candidates.length !== 1
    ) {
        const key = `${run.duel_id}:${buff.cfg_id}`
        if (warned.size < 128 && !warned.has(key)) {
            warned.add(key)
            console.warn(
                `[npc-arena] Guide cost source is not prepared for duel ${run.duel_id}, element ${buff.cfg_id}`,
            )
        }
        return
    }
    const key = candidates[0].key
    // The compiled source paths are acyclic. A new UID cannot repeat the
    // same configured one-shot node, including after a Del or reconnect.
    if (run.guide_cost_receipts?.[key]) return
    const amount = evaluateArenaFormula(spec.value_formula, { parameter: (index) => spec.parameters[index] })
    ensure(Number.isFinite(amount), 'Arena guide cost amount is invalid', ErrorCode.GameConfig)
    // The native Add report follows BeforeExecute; don't roll probability again.
    advanceArenaEnergy(c)
    const current = c.state.combat.npcDuel,
        energy = current.energy?.[1]
    ensure(energy, 'Arena action point state unavailable', ErrorCode.InvalidLogic)
    const points = Math.max(0, Math.min(arenaTiming(c.tables, run.duel_id).max, energy.points + amount * 100))
    c.state.combat.npcDuel = {
        ...current,
        energy: { ...current.energy, 1: { ...energy, points } },
        guide_cost_receipts: { ...current.guide_cost_receipts, [key]: { uid: event.uniqueId, at_ms: arenaMillis(c) } },
    }
    if (points !== energy.points) publishArenaEnergy(c)
}
