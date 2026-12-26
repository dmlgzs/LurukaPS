import { editStatePath } from './borrowed-state.js'
import { combatEntityView } from './combat-enemy-lifecycle.js'
import { petFavorConstant, petFavorPlan, applyPetFavorPlan } from './pet-favor.js'
import { rewardSource } from './reward-source.js'
import { actorSlot, findActor } from './roster-index.js'
import { heroView, petView, managePets, editPet } from './roster-draft.js'
import { readFormationManager } from './trial-actors.js'

// 10729 reports each kill even at the daily cap. Currency 5 is presentation
// metadata here. The actual gain is carried by individual 6517 records.
export function settleDungeonPetFavor(c, deaths, objectIds, { trial = false } = {}) {
    const { state, tables } = c
    if (state.sharedTeamRun || state.combat?.map_id !== state.world.map_id) return
    let amount = 0,
        reward
    for (const id of deaths) {
        const actor = combatEntityView(state.combat, id)
        if (!actor || actor.hp !== 0 || actor.captured || actor.npc_duel || !objectIds.includes(actor.object_id))
            continue
        const pack = tables.find('enemy_pack', actor.pack_id)
        if (!pack || pack.ECampType === 2 || pack.specialCreateType === 1) continue
        if (!reward) {
            const itemnum = petFavorConstant(tables, 'BATTLE_DROP_PET_FAVORABILITY')
            if (!itemnum) return
            const item = { itemtype: 10, itemid: 5, itemnum, sort_arg1: 2 }
            reward = { src: rewardSource(tables, 'dungeonPetFavor'), rewards: [{ ...item, display_items: [item] }] }
        }
        c.push('CSProtoFightReward', { obj_id: id, reason: 0, rewards: reward })
        amount += reward.rewards[0].itemnum
    }
    if (!amount || trial) return
    const manager = readFormationManager(state)
    const group = manager?.groups.find((row) => row.id === manager.cur_group)
    if (!group) return
    const heroes = heroView(state),
        roster = petView(state),
        recipients = new Map()
    for (const { hero_id, pet_id } of group.heros) {
        if (!pet_id || pet_id === '0' || recipients.has(pet_id)) continue
        const hero = findActor(heroes, hero_id)
        if (!hero || hero.trail || hero.abyss || hero.pet_id !== pet_id || (hero.trial_pet && hero.trial_pet !== '0'))
            continue
        const slot = actorSlot(roster, pet_id),
            pet = roster[slot]
        if (pet?.type !== 1 || pet.trial || pet.trail || pet.is_trial || pet.abyss || pet.hero_id !== hero_id) continue
        const plan = petFavorPlan(tables, state, pet, amount, 160, c.now)
        if (plan.gained) recipients.set(pet_id, { slot, plan })
    }
    if (!recipients.size) return
    // Report forks borrow the roster. Detach only changed rows and retain
    // the sparse persistence hint on published rosters.
    const close = managePets(state, (pet) => ({ ...pet }))
    editStatePath(state, ['petCaressPeriods'])
    const pets = [],
        actorIds = new Set()
    for (const [id, { slot, plan }] of recipients) {
        const pet = close ? editPet(state, id, slot) : editStatePath(state, ['pets', slot])
        applyPetFavorPlan(state, pet, plan)
        pets.push(pet)
        if (plan.levels) actorIds.add(pet.hero_id).add(id)
    }
    close?.()
    const beforeRevision = state.petRevision ?? 0
    state.petRevision = beforeRevision + 1
    if (!actorIds.size && state.handbookObservedPetRevision === beforeRevision)
        state.handbookObservedPetRevision = state.petRevision
    c.dungeonFavorSync = { beforeRevision, pets, actorIds }
}
