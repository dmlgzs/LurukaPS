import { heroView, petView } from './roster-draft.js'
import { combatState } from './combat-state.js'
import { findActor } from './roster-index.js'
import { readDraftField } from './dirty-rows.js'
import { createHash } from 'node:crypto'
import policy from '../configs/friendly-pet-life-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { readFormationManager, temporaryHeroes, temporaryPets } from './trial-actors.js'
import { heroModules, petModules, heroBattleLimits } from './battle.js'
import { recordPetDefeat } from './pet-defeat-progress.js'
import {
    friendlyPetLife,
    initialPetHp,
    friendlyPetBattleInfo,
    friendlyPetSp,
    saveFriendlyPetLife,
    rebaseFriendlyPetMax,
} from './friendly-pet-state.js'

const scopes = new Map(),
    definitions = new WeakMap()
function scope(key) {
    ensure(
        typeof key === 'string' && key.length > 0,
        'Friendly pet life has no admitted connection',
        ErrorCode.GameConfig,
    )
    if (!scopes.has(key)) {
        if (scopes.size >= 64) scopes.delete(scopes.keys().next().value)
        scopes.set(key, createHash('sha256').update(key).digest('hex'))
    }
    return scopes.get(key)
}
function admitted(state, id) {
    if (state.combat?.npcDuel || state.sharedTeamRun || state.abyssRun?.map_id === state.world.map_id) return null
    if (!['2', '9'].includes((BigInt(id) >> 56n).toString())) return null
    const manager = readFormationManager(state),
        group = manager?.groups.find((row) => row.id === manager.cur_group),
        slot = group?.heros.find((row) => row.hero_id && row.hero_id !== '0' && row.pet_id === id)
    if (!slot) return null
    const pet = findActor(petView(state), id) ?? temporaryPets(state).find((row) => row.guid === id),
        hero =
            findActor(heroView(state), slot.hero_id) ?? temporaryHeroes(state).find((row) => row.guid === slot.hero_id)
    return pet && hero ? { pet, hero } : null
}
function recoveryDefinition(tables) {
    if (definitions.has(tables)) return definitions.get(tables)
    ensure(
        policy.enabled &&
            policy.version === 1 &&
            policy.origin === 'LOCAL' &&
            policy.model === 'current-bound-pet-life-v1' &&
            policy.clock === 'online-unpaused-living-bound-hero' &&
            policy.offline === 'stop' &&
            policy.unbound === 'stop' &&
            policy.scope === 'current-combat-runtime' &&
            policy.rebornAttribute === 302,
        'Unsupported friendly pet life policy',
        ErrorCode.FunctionClosed,
    )
    const row = tables.get('battle_info').find((row) => row.attrVal === policy.rebornAttribute)
    ensure(
        row && [0, 1, 2].includes(row.isCalRatio) && Number.isFinite(row.attrDefault),
        'Friendly pet recovery attribute is unavailable',
        ErrorCode.GameConfig,
    )
    const result = { row, ratio: row.isCalRatio === 1 ? 10000 : row.isCalRatio === 2 ? 1000 : 1 }
    definitions.set(tables, result)
    return result
}
export function friendlyPetTarget(c, id) {
    if (c.sharedBattle) return null
    const source = admitted(c.state, id)
    if (!source) return null
    const modules = petModules(c.tables, c.state, source.pet, [heroModules(c.tables, c.state, source.hero, true)])
    return { ...source, id, max_hp: heroBattleLimits(modules).hp, duration: petRecoveryDuration(c.tables, modules) }
}
function petRecoveryDuration(tables, modules) {
    const definition = recoveryDefinition(tables),
        values = modules.modules
            .flatMap((m) => m.sub_modules)
            .flatMap((m) => m.attrs.attrs)
            .filter((attr) => attr.attr_id === policy.rebornAttribute),
        raw = values.length ? values.reduce((sum, attr) => sum + Number(attr.attr_val), 0) : definition.row.attrDefault
    let duration = Math.fround(Math.fround(raw) / definition.ratio)
    if (definition.row.useMininumValue) duration = Math.max(duration, definition.row.minimumValue / definition.ratio)
    if (definition.row.useMaximumValue) duration = Math.min(duration, definition.row.maximumValue / definition.ratio)
    ensure(Number.isFinite(duration) && duration > 0, 'Friendly pet recovery duration is invalid', ErrorCode.GameConfig)
    return duration
}
// Consume only new imports after entry repairs select the destination.
// Reuse the actual login modules and limits. No extra roster pass and
// no new injury clocks for a healthy party.
export function takeCapturedPetVitals(state, tables, now) {
    const saved = state.capturedPetVitals
    if (!saved) return
    delete state.capturedPetVitals
    let combat, restored
    return (actor, limits) => {
        const id = actor.hero_guid,
            row = saved[id]
        if (!row || row.config_id !== actor.hero_conf_id || actor.type !== 2) return
        if (row.hp >= limits.hp && !row.sp) return
        combat ??= combatState(state, now)
        if (row.hp < limits.hp && !combat.friendlyPets?.[id]) {
            if (!restored) combat.friendlyPets = restored = { ...combat.friendlyPets }
            restored[id] = {
                version: 1,
                uuid: id,
                config_id: row.config_id,
                hero_id: row.hero_id,
                max_hp: limits.hp,
                hp: row.hp,
                alive_state: 0,
                remaining: 0,
                duration: petRecoveryDuration(tables, actor),
            }
        }
        if (row.sp && limits.sp) (combat.petSp ??= {})[id] ??= Math.min(row.sp, limits.sp)
    }
}
function running(c, source) {
    const hero = c.state.player.heros_info.battle_infos.find((row) => row.hero_id === source.hero.guid)
    return !c.state.world.pause?.operate && !!hero && hero.hp > 0 && hero.alive_state === 0
}
export function changeFriendlyPetHealth(c, target, delta, hurt, onHealthChange) {
    ensure(Number.isSafeInteger(delta), 'Friendly pet HP change is invalid', ErrorCode.GameConfig)
    rebaseFriendlyPetMax(c.state, target.id, target.max_hp)
    const previous = friendlyPetLife(c.state, target.id),
        legacy = c.state.combat.entities[target.id],
        oldHp = previous?.hp ?? initialPetHp(legacy, target.max_hp),
        wasDown = previous?.alive_state === 1 || (!previous && legacy?.alive_state === 1 && oldHp === 0),
        hp = wasDown ? Math.min(oldHp, target.max_hp) : Math.max(0, Math.min(target.max_hp, oldHp + delta)),
        down = wasDown || hp === 0,
        remaining = down ? previous?.remaining || target.duration : 0,
        clock = down
            ? (previous?.clock ?? {
                  at: c.now,
                  session: scope(c.combatSessionId),
                  ready: true,
                  running: running(c, target),
              })
            : undefined
    saveFriendlyPetLife(c.state, target.id, {
        version: 1,
        uuid: target.id,
        config_id: target.pet.config_id,
        hero_id: target.hero.guid,
        max_hp: target.max_hp,
        hp,
        alive_state: down ? 1 : 0,
        duration: down && previous?.alive_state === 1 ? previous.duration : target.duration,
        remaining,
        clock,
    })
    recordPetDefeat(c, {
        actorId: target.id,
        previousHp: oldHp,
        hp,
        delta,
        wasDown,
        hurt,
        lifecycle: 'normal-formation',
    })
    if (hp !== oldHp) onHealthChange?.(hp - oldHp)
    return friendlyPetBattleInfo(c.state, target.id)
}
// Life edits replace the roster map (including import and dungeon return).
// Cache membership only. The active session, clock and party can change
// independently and must be checked on every call.
const recoveryIndexes = new WeakMap()
function recoveryIds(state, rows) {
    let ids = recoveryIndexes.get(rows)
    if (!ids) {
        ids = Object.keys(rows).filter((id) => friendlyPetLife(state, id).alive_state === 1)
        recoveryIndexes.set(rows, ids)
    }
    return ids
}
export function friendlyPetLifeDue(state, now, key) {
    if (state.combat?.map_id !== state.world.map_id || !state.combat.friendlyPets) return false
    const session = scope(key)
    return recoveryIds(state, state.combat.friendlyPets).some((id) => {
        const row = friendlyPetLife(state, id)
        return (
            row.alive_state === 1 &&
            row.clock.session === session &&
            row.clock.running &&
            now - row.clock.at >= row.remaining
        )
    })
}
export function settleFriendlyPetLife(c, { ready = false, replay = false, enter = false, leave = false } = {}) {
    const combat = c.state.combat
    const saved = combat && readDraftField(combat, 'friendlyPets')
    if (combat?.map_id !== c.state.world.map_id || !saved) return
    const session = scope(c.combatSessionId),
        infos = []
    let rows = saved
    for (const id of replay ? Object.keys(saved) : recoveryIds(c.state, saved)) {
        const old = friendlyPetLife(c.state, id)
        if ((!replay && old.alive_state === 0) || (leave && old.clock?.session !== session)) continue
        const source = admitted(c.state, id)
        let row = old
        if (old.alive_state === 1) {
            ensure(
                Number.isSafeInteger(c.now) && c.now >= 0,
                'Friendly pet server clock is invalid',
                ErrorCode.GameConfig,
            )
            const sameSession = !enter && old.clock.session === session,
                elapsed = sameSession && old.clock.running ? Math.max(0, c.now - old.clock.at) : 0,
                remaining = Math.max(0, old.remaining - elapsed),
                isReady = !leave && (ready || (!enter && sameSession && old.clock.ready)),
                enabled = isReady && !!source && running(c, source),
                hp = remaining ? Math.floor(old.max_hp * (1 - remaining / old.duration)) : old.max_hp,
                clock = remaining ? { at: c.now, session, ready: isReady, running: enabled } : undefined
            ensure(!sameSession || c.now >= old.clock.at, 'Friendly pet server clock regressed', ErrorCode.GameConfig)
            if (
                remaining !== old.remaining ||
                enter ||
                leave ||
                old.clock.session !== session ||
                old.clock.ready !== isReady ||
                old.clock.running !== enabled ||
                (old.clock.running && old.clock.at !== c.now)
            ) {
                row = { ...old, hp, remaining, alive_state: remaining ? 1 : 0, clock }
                if (rows === saved) rows = { ...saved }
                rows[id] = row
            }
            if (source && !remaining)
                infos.push({ uuid: id, hp, sp: friendlyPetSp(c.state, id), alive_state: 0, reason: 0 })
        }
        if (source && replay && !infos.some((info) => info.uuid === id))
            infos.push({
                uuid: id,
                hp: row.hp,
                sp: friendlyPetSp(c.state, id),
                alive_state: row.alive_state,
                reason: 1,
            })
    }
    // Movement/other deferred requests may share the old combat root. Fork it
    // here; reducer writes use their existing isolated root and COW row map.
    if (rows !== saved) c.state.combat = { ...combat, friendlyPets: rows }
    if (infos.length) c.pushBefore('CSProtoObjBattleInfoSync', { infos })
}
