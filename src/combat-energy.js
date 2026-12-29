import { readDraftField } from './dirty-rows.js'
import { soloMemberBefore, publishSoloMemberChange } from './current-map-attributes.js'
import { sharedHeroModules, petModules, heroBattleLimits, battleAttributeTotals } from './battle.js'
import { activeFormationManager, temporaryHeroes, temporaryPets, readFormationManager } from './trial-actors.js'
import { linkedPets, energySnapshot } from './roster-index.js'
import { friendlyPetSp, friendlyPetBattleInfo } from './friendly-pet-state.js'
import { playerIsInBattle } from './player-battle-state.js'
import { observeStarHealing, tickStarHealing } from './star-healing.js'
import { sceneModePayload } from './scene-mode.js'
import { combatBases } from './combat-base-properties.js'
import { combatFloatPropertyValue } from './npc-kibo-properties.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import policy from '../configs/combat-energy-policy.json' with { type: 'json' }
import { petView, heroView } from './roster-draft.js'
import { battleDerived } from './battle-resident.js'
import { requestStateWrite } from './request-writes.js'

ensure(
    policy.version === 1 &&
        typeof policy.enabled === 'boolean' &&
        policy.model === 'separate-natural-and-explicit-fractions',
    'Invalid combat energy policy',
    ErrorCode.GameConfig,
)
const separateEnergy = (state) => policy.enabled && !state.sharedTeamRun && !state.combat?.npcDuel

const savedSpecs = new WeakMap()
function specMap(saved) {
    if (!Object.isFrozen(saved)) return new Map(Object.entries(saved))
    let specs = savedSpecs.get(saved)
    if (!specs) savedSpecs.set(saved, (specs = new Map(Object.entries(saved))))
    return specs
}
function energyRoster(tables, state) {
    const active = readFormationManager(state),
        formation = active?.groups.find((entry) => entry.id === active.cur_group),
        heroIds = new Set((formation?.heros ?? []).map((entry) => entry.hero_id).filter((id) => id && id !== '0')),
        activePets = [...linkedPets(petView(state)), ...temporaryPets(state)].filter(
            (pet) => heroIds.has(pet.hero_id) && tables.find('template_value', pet.config_id),
        ),
        key = [...heroIds, ...activePets.map((pet) => pet.guid)].join(':')
    return { heroIds, activePets, key }
}
function energyActors(c, battle) {
    const { heroIds, activePets, key } = battleDerived(c, 'energy-roster', (state) => energyRoster(c.tables, state))
    if (battle.energyModel === 3 && battle.energyActorKey === key && battle.energySpecs)
        return specMap(battle.energySpecs)
    const heroes = [...heroView(c.state), ...temporaryHeroes(c.state)].filter((hero) => heroIds.has(hero.guid)),
        modules = heroes.map((hero) => sharedHeroModules(c.tables, c.state, hero)),
        specs = new Map()
    const add = (id, info, kind, owner = id) => {
        const totals = battleAttributeTotals(info, true)
        const bases = combatBases(c.tables, totals)
        const { sp: maxSp, hp: maxHp } = heroBattleLimits(info, totals)
        if (maxSp > 0) specs.set(id, { kind, maxSp, bases, owner, ...(kind === 'pet' ? { maxHp } : {}) })
    }
    for (const info of modules) add(info.hero_guid, info, 'hero')
    for (const pet of activePets) add(pet.guid, petModules(c.tables, c.state, pet, modules), 'pet', pet.hero_id)
    battle.petSp ??= {}
    battle.energyRemainders ??= {}
    battle.energyActorKey = key
    battle.energySpecs = energySnapshot(specs, key)
    battle.energyModel = 3
    return specs
}
export function advanceCombatEnergy(c, battle, changed, { petVitals } = {}) {
    const specs = energyActors(c, battle),
        nowMs = c.arena_now_ms ?? c.now * 1000,
        mode = battleDerived(c, 'scene-mode', (state) => sceneModePayload(c.tables, state)),
        paused =
            readDraftField(c.state.world, 'pause')?.operate &&
            c.tables.find('scene_mode', mode?.mode)?.isTimeStop === 1,
        inBattle = !battle.npcDuel && battleDerived(c, 'in-battle', playerIsInBattle),
        active = inBattle && !paused,
        anchor = battle.energyUpdatedAtMs ?? nowMs,
        seconds = active && battle.energyRecoverActive === true ? Math.max(0, nowMs - anchor) / 1000 : 0,
        manager = readFormationManager(c.state),
        control = manager?.groups.find((g) => g.id === manager.cur_group)?.control,
        separate = separateEnergy(c.state)
    // The old mixed carry stays in energyRemainders. Its historical source
    // cannot be reconstructed; preserve it, without inventing natural credit.
    if (separate && readDraftField(battle, 'energyNaturalRemainders') == null) battle.energyNaturalRemainders = {}
    ensure(Number.isSafeInteger(nowMs) && nowMs >= 0, 'Invalid energy clock', ErrorCode.GameConfig)
    battle.energyUpdatedAt = c.now
    // Native recoverInterval uses localTime, which advances outside combat
    // too. Supported pause/resume and login boundaries use this same anchor.
    if (!paused && battle.energyLocalRunning === true)
        battle.energyLocalTimeMs = (battle.energyLocalTimeMs ?? 0) + Math.max(0, nowMs - anchor)
    battle.energyLocalRunning = !paused
    battle.energyUpdatedAtMs = nowMs
    observeStarHealing(c, battle, inBattle)
    battle.energyRecoverActive = active
    let infoList
    const heroInfos = new Map(),
        heroInfo = (id) => {
            const list = c.state.player.heros_info.battle_infos
            if (list !== infoList) {
                infoList = list
                heroInfos.clear()
            }
            if (!heroInfos.has(id))
                heroInfos.set(
                    id,
                    list.find((h) => h.hero_id === id),
                )
            return heroInfos.get(id)
        }
    const set = (id, spec, milli) => {
        const hero = spec.kind === 'hero' && heroInfo(id),
            before = hero ? hero.sp : friendlyPetSp(c.state, id),
            // Keep fractional milli-points across reports. Flooring each
            // packet turns native0.417/sec into0.416/sec at one-second cadence.
            bounded = Math.max(0, Math.min(spec.maxSp * 1000, milli)),
            after = Math.floor(bounded / 1000)
        if (spec.kind === 'hero' && !hero) return
        const remainder = bounded % 1000
        if (battle.energyRemainders[id] !== remainder) requestStateWrite(c.state, 'combat.energyRemainders')
        battle.energyRemainders[id] = remainder
        if (separate && after >= spec.maxSp) {
            if (battle.energyNaturalRemainders[id] !== 0) requestStateWrite(c.state, 'combat.energyNaturalRemainders')
            battle.energyNaturalRemainders[id] = 0
        }
        if (hero) hero.sp = after
        else battle.petSp[id] = after
        if (after !== before) {
            requestStateWrite(c.state, hero ? 'player.heros_info.battle_infos' : 'combat.petSp')
            changed.set(
                id,
                hero
                    ? { uuid: id, hp: hero.hp, sp: after, alive_state: hero.alive_state, reason: 0 }
                    : // A simultaneous hit or an earlier row in this report
                      // may already have committed the pet's HP and death state.
                      { uuid: id, reason: 0, ...changed.get(id), sp: after },
            )
        }
    }
    const current = (id, spec) =>
        (spec.kind === 'hero' ? (heroInfo(id)?.sp ?? 0) : friendlyPetSp(c.state, id)) * 1000 +
        (battle.energyRemainders[id] ?? 0)
    if (seconds)
        for (const [id, spec] of specs) {
            const hero = heroInfo(id)
            if (hero && (hero.hp <= 0 || hero.alive_state !== 0)) continue
            const rate = recoveryRate(c.tables, battle, id, spec, control)
            if (!Number.isFinite(rate) || rate <= 0) continue
            const gain = rate * 1000 * seconds
            if (separate) {
                const raw = (battle.energyNaturalRemainders[id] ?? 0) + gain,
                    whole = Math.floor(raw / 1000)
                if (battle.energyNaturalRemainders[id] !== raw - whole * 1000)
                    requestStateWrite(c.state, 'combat.energyNaturalRemainders')
                battle.energyNaturalRemainders[id] = raw - whole * 1000
                set(id, spec, current(id, spec) + whole * 1000)
            } else set(id, spec, current(id, spec) + gain)
        }
    const reported = (id, snapshot, delta = 0) => {
        const spec = specs.get(id)
        if (!spec) return
        const old = current(id, spec),
            absolute = Number.isInteger(snapshot) && snapshot >= 0 ? snapshot * 10 : null,
            change = Number.isInteger(delta) ? delta * 10 : 0
        // Native ParseInfo samples SP; it does not authorize positive energy.
        // Importing an older high snapshot could refund an accepted ultimate.
        // Shared/arena runs retain their separate, preexisting snapshot path.
        const legacy = c.state.sharedTeamRun || battle.npcDuel,
            next = legacy
                ? snapshot === undefined
                    ? old + change
                    : Math.max(old, absolute ?? old)
                : old + Math.min(0, change)
        set(id, spec, next)
    }
    return {
        report: reported,
        // Share live rows, including misses, only within this report. A
        // replaced battle_infos list invalidates the lookup above.
        heroInfo,
        specs,
        alive: (id) => {
            const spec = specs.get(id)
            if (!spec) return false
            const info = spec.kind === 'hero' ? heroInfo(id) : (petVitals?.(id) ?? friendlyPetBattleInfo(c.state, id))
            if (spec.kind === 'hero') return !!info && info.hp > 0 && info.alive_state === 0
            return info ? info.hp > 0 && info.alive_state === 0 : battle.entities[id]?.hp !== 0
        },
        property: (id, key) =>
            combatFloatPropertyValue(c.tables, specs.get(id).bases, battle.entities[id]?.break_properties, key),
        credit: (id, points) => {
            const spec = specs.get(id)
            if (spec && Number.isFinite(points) && points !== 0) set(id, spec, current(id, spec) + points * 1000)
        },
    }
}

function recoveryRate(tables, battle, id, spec, control) {
    const property = (key) => combatFloatPropertyValue(tables, spec.bases, battle.entities[id]?.break_properties, key)
    return property(spec.owner === control ? 110 : 226) * (1 + property(227))
}

// Settle the OLD role/phase before a transition; calling again afterwards
// arms the new phase at the same millisecond without retroactive credit.
export function settleCombatEnergy(c, excludeId) {
    const battle = c.state.combat
    if (!battle || battle.map_id !== c.state.world.map_id || battle.npcDuel || c.state.sharedTeamRun) return 0
    const changed = new Map()
    advanceCombatEnergy(c, battle, changed)
    const infos = [...changed.values()].filter((info) => info.uuid !== excludeId)
    if (infos.length) c.push('CSProtoObjBattleInfoSync', { infos })
    return infos.length
}

export function tickCombatRecovery(c) {
    const before = soloMemberBefore(c.state)
    settleCombatEnergy(c)
    if (c.state.combat?.starHealAt !== undefined) tickStarHealing(c)
    publishSoloMemberChange(c, before)
}
// Login preserves balances, not an online clock belonging to the old client.
export function resetCombatEnergyClock(state) {
    if (!state.combat) return
    delete state.combat.energyUpdatedAtMs
    delete state.combat.starHealAt
    state.combat.energyRecoverActive = false
    state.combat.energyLocalRunning = false
}

// The existing scheduler only opens a draft for a due SP point or HP pulse.
// No per-frame source reconstruction, new timer or sub-point database writes.
export function combatEnergyDue(tables, state, nowMs) {
    const at = nextCombatEnergyAt(tables, state, nowMs)
    return at > 0 && at <= nowMs
}

export function nextCombatEnergyAt(tables, state, nowMs) {
    const battle = state.combat
    if (
        !battle ||
        battle.map_id !== state.world.map_id ||
        battle.npcDuel ||
        state.sharedTeamRun ||
        (!battle.energyRecoverActive && battle.starHealAt === undefined) ||
        !Number.isSafeInteger(battle.energyUpdatedAtMs)
    )
        return 0
    const mode = sceneModePayload(tables, state)
    if (state.world.pause?.operate && tables.find('scene_mode', mode?.mode)?.isTimeStop === 1) return 0
    if (!battle.energyRecoverActive)
        return battle.energyUpdatedAtMs + Math.max(0, battle.starHealAt - (battle.energyLocalTimeMs ?? 0))
    if (battle.energyModel !== 3 || !battle.energySpecs) return nowMs
    const manager = activeFormationManager(state),
        control = manager?.groups.find((g) => g.id === manager.cur_group)?.control,
        remainders = separateEnergy(state) ? battle.energyNaturalRemainders : battle.energyRemainders
    let next = Infinity
    for (const [id, spec] of Object.entries(battle.energySpecs)) {
        const hero = spec.kind === 'hero' && state.player.heros_info.battle_infos.find((h) => h.hero_id === id)
        if (hero && (hero.hp <= 0 || hero.alive_state !== 0)) continue
        const sp = hero ? hero.sp : friendlyPetSp(state, id)
        if (sp >= spec.maxSp) continue
        const rate = recoveryRate(tables, battle, id, spec, control)
        if (Number.isFinite(rate) && rate > 0)
            next = Math.min(
                next,
                battle.energyUpdatedAtMs + Math.ceil(((1 - (remainders?.[id] ?? 0) / 1000) / rate) * 1000),
            )
    }
    return Number.isFinite(next) && playerIsInBattle(state) ? next : 0
}

// Compose with the scheduler's existing runtime fork. Only these additional
// mutable branches belong to ordinary SP; module/base property caches are read-only.
export function forkCombatEnergyState(base) {
    return {
        ...base,
        player: {
            ...base.player,
            heros_info: {
                ...base.player.heros_info,
                battle_infos: base.player.heros_info.battle_infos.map((info) => ({ ...info })),
            },
        },
        combat: {
            ...base.combat,
            petSp: { ...base.combat?.petSp },
            energyRemainders: { ...base.combat?.energyRemainders },
            energyNaturalRemainders: { ...base.combat?.energyNaturalRemainders },
        },
    }
}
