import { combatState } from './combat-state.js'
import { currentMapFormation } from './current-map-member.js'
import { friendlyPetLife, friendlyPetSp } from './friendly-pet-state.js'
import { dungeonReturnCooldowns, publishHeroCooldowns } from './hero-cooldowns.js'
import { heroView, petView } from './roster-draft.js'
import { findActor } from './roster-index.js'
import forcedTrial from '../configs/forced-trial-energy-policy.json' with { type: 'json' }

function permanentParty(state) {
    const { slots } = currentMapFormation(state)
    const ids = new Set()
    for (const { hero_id, pet_id } of slots) {
        const hero = findActor(heroView(state), hero_id)
        if (!hero || hero.trail || hero.trial || hero.type === 2) continue
        ids.add(hero_id)
        if (!pet_id || pet_id === '0') continue
        const pet = findActor(petView(state), pet_id)
        if (pet?.hero_id === hero_id && pet.type !== 2 && !pet.abyss && !pet.is_trial) ids.add(pet_id)
    }
    return ids
}

// Snapshot against the old map before changing world.map_id. The destination
// may build its own enemy runtime before the party is restored.
export function detachSceneParty(c) {
    const party = snapshotDungeonParty(c)
    delete c.state.combat
    return party
}

// Dungeon returns have two distinct vital snapshots. The first closes the dungeon, the
// second primes the restored world formation. Do not bring the encounter
// itself (enemies, projectiles, cast ownership) into the destination map.
export function leaveSoloDungeonParty(c) {
    const saved = snapshotDungeonParty(c, true)
    if (saved) return (returning) => restoreDungeonParty(returning, saved)
}

// Cultivation replaces the whole roster until the trial ends. Keep only the
// permanent actors' combat data, never the outgoing encounter or trial copies.
export function snapshotDungeonParty(c, notify = false, { includeCooldowns = true, suspendEnergy = false } = {}) {
    const state = c.state
    if (state.sharedTeamRun) return
    const suspend = suspendEnergy && forcedTrial.zeroSuspendedEnergy
    const current = state.combat?.map_id === state.world.map_id
    if (!current && !suspend) return
    const ids = permanentParty(state)
    const display = suspend ? { suspended_energy_ids: [...ids] } : undefined
    if (!current) return { pets: [], ...display }
    const cooldowns = includeCooldowns ? dungeonReturnCooldowns(c, ids) : undefined
    const infos = notify ? [] : null,
        pets = []
    for (const guid of ids) {
        const hero = state.player.heros_info.battle_infos.find((row) => row.hero_id === guid)
        if (hero) {
            infos?.push({ uuid: guid, hp: hero.hp, sp: hero.sp, alive_state: hero.alive_state, reason: 4 })
            continue
        }
        const life = friendlyPetLife(state, guid)
        const sp = friendlyPetSp(state, guid)
        infos?.push({ uuid: guid, sp, ...(life ? { hp: life.hp, alive_state: life.alive_state } : {}), reason: 0 })
        if (life || state.combat.petSp?.[guid] !== undefined || state.combat.entities?.[guid]?.sp !== undefined)
            pets.push({ guid, life, sp })
    }
    if (notify && cooldowns) publishHeroCooldowns(c)
    if (infos?.length) c.push('CSProtoObjBattleInfoSync', { infos })
    if (!cooldowns && !pets.length && !display) return
    return { pets, cooldowns, ...display }
}

export function restoreDungeonParty(returning, saved, notify = true) {
    if (!saved || returning.state.sharedTeamRun) return
    const restored = permanentParty(returning.state)
    const cooldowns = saved.cooldowns && dungeonReturnCooldowns(returning, restored, saved.cooldowns)
    const active = saved.pets.filter((p) => restored.has(p.guid))
    if (!cooldowns && !active.length) return
    const battle = combatState(returning.state, returning.now)
    let restoredLife
    for (const { guid, life, sp } of active) {
        ;(battle.petSp ??= {})[guid] = sp
        if (!life) continue
        const row =
            life.alive_state === 1
                ? { ...life, clock: { ...life.clock, at: returning.now, ready: false, running: false } }
                : life
        if (!restoredLife) battle.friendlyPets = restoredLife = { ...battle.friendlyPets }
        restoredLife[guid] = row
    }
    if (cooldowns) {
        battle.heroCooldowns = cooldowns
        if (notify) publishHeroCooldowns(returning)
    }
}
