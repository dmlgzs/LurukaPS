import catalog from '../configs/npc-arena-sp-effects.json' with { type: 'json' }
import { arenaSimulationMillis } from './npc-kibo-time.js'
import { arenaElementReportedExpiry } from './npc-kibo-controls.js'
import { evaluateArenaFormula } from './npc-kibo-formulas.js'
import { currentElementParameters } from './combat-break.js'
import { observeArtifactSources } from './source-diagnostics.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

observeArtifactSources('npc-arena-sp-effects', catalog.sources)
const F = Math.fround,
    indexes = new WeakMap()

export function arenaSpEffectCandidate(c, event) {
    return !!(catalog.elements[event.buff?.cfg_id] || c.state.combat?.npcDuel?.sp_effects?.[event.uniqueId])
}

// Called only for accepted10705 elements, after settling the old SP interval.
// The target is the executor of an already-injected effect: don't infer an
// aura's recipients, roll its probability again or trust buff.change_value.
export function recordArenaSpEffect(c, event) {
    const run = c.state.combat?.npcDuel,
        id = String(event.uniqueId),
        previous = run?.sp_effects?.[id]
    if (!run || run.result || run.entities_sent === false || run.map_id !== c.state.world.map_id) return
    const effects = { ...run.sp_effects }
    if (event.op === 2) delete effects[id]
    else if (previous && (event.op === 3 || (event.op === 7 && !event.buff?.cfg_id)))
        effects[id] = { ...previous, layer: event.buff?.layer ?? 0 }
    else if ([1, 7].includes(event.op)) {
        const buff = event.buff,
            spec = catalog.elements[buff?.cfg_id],
            target = String(event.tar_id),
            source = run.actors[String(buff?.source_id)]
        if (!spec || !run.actors[target] || !source || String(buff.executor_id) !== target) return
        const skill = buff.from_params ?? 0,
            level = source.skill_levels?.[skill] ?? 1,
            parameters = currentElementParameters(c, buff.cfg_id, { functionParams: spec.parameters }, skill, level),
            value = evaluateArenaFormula(spec.formula, { parameter: (index) => parameters[index] }),
            begin = String(buff.begin_time ?? '0'),
            duration = String(buff.total_time ?? '0'),
            paused = String(buff.pause_time ?? '0'),
            same =
                previous?.config_id === buff.cfg_id &&
                previous.begin === begin &&
                previous.duration === duration &&
                previous.paused === paused
        ensure(Number.isFinite(value), 'Invalid arena SP effect output', ErrorCode.GameConfig)
        effects[id] = {
            config_id: buff.cfg_id,
            target,
            attribute: spec.attribute,
            value,
            layer: buff.layer ?? 1,
            begin,
            duration,
            paused,
            expires_ms: same ? previous.expires_ms : arenaElementReportedExpiry(c, begin, duration, paused),
        }
    } else return
    // Bound the runtime projection independently of the general element bag.
    ensure(Object.keys(effects).length <= 2048, 'Too many arena SP effects', ErrorCode.InvalidArgument)
    c.state.combat.npcDuel = { ...run, sp_effects: effects }
}

export function arenaSpEffectValues(c, uuid, attribute, at) {
    const effects = c.state.combat?.npcDuel?.sp_effects
    if (!effects) return 0
    let index = indexes.get(effects)
    if (!index) {
        index = new Map()
        for (const effect of Object.values(effects)) {
            const key = `${effect.target}:${effect.attribute}`,
                list = index.get(key) ?? []
            list.push(effect)
            index.set(key, list)
        }
        indexes.set(effects, index)
    }
    const matches = index.get(`${uuid}:${attribute}`)
    if (!matches?.length) return 0
    const time = at ?? arenaSimulationMillis(c)
    let value = 0
    for (const effect of matches) {
        if (effect.expires_ms !== null && BigInt(effect.expires_ms) <= BigInt(time)) continue
        value = F(value + F(effect.value * effect.layer))
    }
    return value
}
