import catalog from '../configs/current-hit-sp.json' with { type: 'json' }
import { currentServerDamageElement } from './combat-break.js'
import { breakActor } from './combat-break-properties.js'
import { combatFloatPropertyValue } from './npc-kibo-properties.js'
import { combatSessionScope } from './combat-hurt-receipts.js'
import { registeredWorldSummonChain } from './damage-owner.js'
import { activeFormationManager } from './trial-actors.js'
import { arenaSkillLogic } from './kibo-arena-attributes.js'
import { observeArtifactSource, observeArtifactSources } from './source-diagnostics.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

observeArtifactSources('combat-hit-sp', catalog.sources)
observeArtifactSource('combat-hit-sp-global', catalog.globalSource)
const F = Math.fround,
    object = (v) => v && typeof v === 'object' && !Array.isArray(v),
    warnings = new Set(),
    rosters = new WeakMap()
export const spSourceParameter = (v) =>
    typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) && BigInt(v) <= 0xffffffffffffffffn
ensure(
    catalog.schema === 1 &&
        JSON.stringify(catalog.fields) === '["recoverSP","petRecoverSP","recoverInterval"]' &&
        Number.isFinite(catalog.global?.shareEnergyPercent) &&
        Number.isFinite(catalog.global?.petShareEnergyPercent) &&
        object(catalog.elements) &&
        Object.values(catalog.elements).every(
            (r) => Array.isArray(r) && r.length === 3 && r.every(Number.isSafeInteger),
        ),
    'Hit SP configuration is malformed',
    ErrorCode.GameConfig,
)
const maxInterval = Math.max(0, ...Object.values(catalog.elements).map((r) => r[2]))
export function spParty(c) {
    let result = rosters.get(c)
    if (!result) {
        const manager = activeFormationManager(c.state),
            group = manager?.groups.find((g) => g.id === manager.cur_group)
        const slots = [
            ...new Map(
                (group?.heros ?? []).filter((s) => s.hero_id && s.hero_id !== '0').map((s) => [s.hero_id, s]),
            ).values(),
        ]
        result = { slots, ids: new Set(slots.flatMap((s) => [s.hero_id, s.pet_id]).filter((id) => id && id !== '0')) }
        rosters.set(c, result)
    }
    return result
}
export function diagnoseSpRecovery(reason) {
    if (warnings.has(reason)) return
    warnings.add(reason)
    console.warn('[combat-hit-sp]', JSON.stringify({ reason, action: 'keep-hurt-skip-unproven-energy' }))
}
function ledger(c) {
    const old = c.state.combat.hitSpRecovery,
        scope = combatSessionScope(c),
        epoch = c.state.combat.runtimeEpoch
    if (old !== undefined)
        ensure(
            object(old) &&
                old.version === 1 &&
                /^[a-f0-9]{64}$/.test(old.scope) &&
                Number.isSafeInteger(old.epoch) &&
                old.epoch > 0 &&
                object(old.actors) &&
                object(old.starts) &&
                Object.keys(old.actors).length <= 64 &&
                Object.keys(old.starts).length <= 64 &&
                (old.executions === undefined || (object(old.executions) && Object.keys(old.executions).length <= 64)),
            'Hit SP interval ledger is malformed',
            ErrorCode.GameConfig,
        )
    const result =
        old?.scope === scope && old.epoch === epoch ? old : { version: 1, scope, epoch, actors: {}, starts: {} }
    if (
        Object.keys(result.starts).length < 64 &&
        Object.keys(result.actors).length < 64 &&
        Object.keys(result.executions ?? {}).length < 64
    )
        return result
    // Retire unloaded actors, never a still-active actor's unexpired interval.
    const ids = spParty(c).ids
    return {
        ...result,
        starts: Object.fromEntries(Object.entries(result.starts).filter(([id]) => ids.has(id))),
        executions: Object.fromEntries(Object.entries(result.executions ?? {}).filter(([id]) => ids.has(id))),
        actors: Object.fromEntries(Object.entries(result.actors).filter(([id]) => ids.has(id))),
    }
}

// Instant SpElement reports carry the native execution counter, separate from
// damage indexes. Keep its high-water mark across active skill timer resets.
export function claimSpExecution(c, owner, value) {
    const index = String(value ?? '0')
    if (!spSourceParameter(index) || BigInt(index) === 0n || BigInt(index) >> 32n !== BigInt(c.id)) return false
    const saved = ledger(c),
        prior = saved.executions?.[owner]
    if (prior !== undefined) {
        ensure(spSourceParameter(prior), 'SP execution receipt is malformed', ErrorCode.GameConfig)
        if (BigInt(index) <= BigInt(prior)) return false
    }
    c.state.combat.hitSpRecovery = { ...saved, executions: { ...saved.executions, [owner]: index } }
    return true
}

// SkillPlayer.Start transmits177 (OnSkillStart), clearing THIS actor's map.
// PassiveSubSkillPlayer.Start emits11100 too, but does not transmit177.
export function resetHitSpOnSkillStart(c, actor, request) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel) return
    const logic = arenaSkillLogic(c.tables, request.skill?.skill_id)
    if (!logic || logic.skillLogicType === 6) return
    if (!spParty(c).ids.has(actor)) return
    const index = String(request.verify_info?.battle_index ?? '0')
    if (!spSourceParameter(index) || BigInt(index) === 0n || BigInt(index) >> 32n !== BigInt(c.id)) return
    const saved = ledger(c),
        prior = saved.starts[actor]
    if (prior !== undefined) {
        ensure(spSourceParameter(prior), 'Hit SP skill-start receipt is malformed', ErrorCode.GameConfig)
        if (BigInt(index) <= BigInt(prior)) return
    }
    c.state.combat.hitSpRecovery = {
        ...saved,
        starts: { ...saved.starts, [actor]: index },
        actors: { ...saved.actors, [actor]: {} },
    }
}

// Called before HP mutation, since a killing blow may retire the activation.
// The existing journal also retains Free-before-Hurt facts and snapshots.
export function prepareHitSp(c, hurt, energy) {
    if (c.state.sharedTeamRun || c.state.combat?.npcDuel || !(hurt.dmg_inc_id > 0)) return null
    const matched = currentServerDamageElement(c, hurt)
    if (!matched || matched.config.family !== 'ConfigTDamageElementParams') return null
    const { record, config } = matched,
        values = catalog.elements[record.config_id]
    if (!values) return null
    if (
        record.source_scope !== combatSessionScope(c) ||
        !spSourceParameter(record.source_param) ||
        record.source_param === '0' ||
        (hurt.skill_id !== undefined && hurt.skill_id !== record.skill)
    ) {
        diagnoseSpRecovery('unverified-damage-source-parameter')
        return null
    }
    const owner = energy.specs.has(record.attacker)
        ? record.attacker
        : registeredWorldSummonChain(c, record.attacker)?.owner
    if (!owner || !energy.specs.has(owner) || !spParty(c).ids.has(owner)) return null
    const source = config.snapshot
        ? record.snapshot?.[record.attacker]
        : (energy.specs.get(record.attacker) ?? breakActor(c, record.attacker))
    if (!source?.bases) {
        diagnoseSpRecovery('unavailable-attacker-property-source')
        return null
    }
    const property = (id) =>
            combatFloatPropertyValue(
                c.tables,
                source.bases,
                config.snapshot ? source.changes : c.state.combat.entities[record.attacker]?.break_properties,
                id,
            ),
        base = F(values[0] / 10000),
        delta = F(base * F(F(1 + property(105)) + property(228)))
    return {
        owner,
        param: record.source_param,
        interval: Math.max(0, values[2]),
        base,
        delta,
        pet: F(values[1] / 10000),
    }
}

function admitInterval(c, hit) {
    const saved = ledger(c),
        previous = saved.actors[hit.owner] ?? {},
        at = c.state.combat.energyLocalTimeMs ?? 0,
        prior = previous[hit.param]
    ensure(
        object(previous) && Object.keys(previous).length <= 1024 && Number.isSafeInteger(at) && at >= 0,
        'Hit SP actor clock is malformed',
        ErrorCode.GameConfig,
    )
    const valid = (r) => object(r) && Number.isSafeInteger(r.at) && r.at >= 0
    if (prior) {
        ensure(valid(prior), 'Hit SP interval receipt is malformed', ErrorCode.GameConfig)
        if (at - prior.at < hit.interval) return false
    }
    const times = { ...previous }
    if (!prior && Object.keys(times).length === 1024) {
        const expired = Object.keys(times).find((key) => valid(times[key]) && at - times[key].at >= maxInterval)
        if (expired === undefined) {
            diagnoseSpRecovery('unexpired-hit-sp-capacity')
            return false
        }
        delete times[expired]
    }
    // Zero-interval executions also update the map: a later effect with the
    // same sourceParam may impose a positive interval.
    times[hit.param] = { at }
    c.state.combat.hitSpRecovery = { ...saved, actors: { ...saved.actors, [hit.owner]: times } }
    return true
}

// Shared native receiver for admitted hurt recovery and instant SpElement.
// Call after hurt snapshots; execution receipts are claimed by the caller.
export function applySpRecovery(c, hit, energy) {
    if (!hit || !admitInterval(c, hit)) return false
    energy.credit(hit.owner, hit.delta)
    if (energy.specs.get(hit.owner).kind !== 'hero') return true
    // Native isAddition bypasses the recipient timer and does not recurse.
    // Keep the source delta even if the originator was already at its cap.
    for (const slot of spParty(c).slots) {
        const id = slot.hero_id,
            additional = id !== hit.owner,
            heroShare = hit.sharePercent ?? catalog.global.shareEnergyPercent
        if (energy.specs.get(id)?.kind !== 'hero') continue
        if (additional) {
            if (heroShare <= 0 || !energy.alive(id)) continue
            energy.credit(id, F(hit.delta * F(heroShare)))
        }
        const pet = slot.pet_id
        if (energy.specs.get(pet)?.owner !== id || !energy.alive(pet)) continue
        const bonus = F(energy.property(pet, 105) + (hit.petUseAtkUp === false ? 0 : energy.property(pet, 228))),
            share = additional
                ? F(hit.petSharePercent ?? catalog.global.petShareEnergyPercent)
                : F(hit.mainPetSharePercent ?? 1),
            delta = F(F(hit.pet * share) * F(1 + bonus))
        energy.credit(pet, delta)
    }
    return true
}
