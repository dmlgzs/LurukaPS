import { editPet } from '../roster-draft.js'
import { ErrorCode } from '../error-codes.js'
import { petAbilityDecay } from '../pet-ability-decay.js'
import { ensure } from './common.js'
import { planPetEvolution } from '../pet-evolution.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'
import { spend, spendCurrency } from '../inventory.js'
import { recordPetAcquisition } from '../pet-catalog.js'
import { availablePetMount } from '../mounts.js'
import { observePermanentPetAcquisition, PetAcquisitionSource } from '../pet-acquisition-context.js'

export function registerPetEvolution(on) {
    on('RankUpPet', (c, r) => {
        requirePlayerOutOfBattle(c, 1004)
        const pet = editPet(c.state, String(r.u64))
        ensure(pet, 'Pet is not owned', ErrorCode.PetNotExist)
        // pagePetEvoTip checks the live ride, not the last selected wheel
        // entry. Movement mode may still be zero just after mounting.
        const { world } = c.state
        ensure(
            world.status !== 1 || String(world.mount) !== pet.guid,
            'Cannot evolve the currently ridden pet',
            ErrorCode.PetRankUpFail,
        )
        ensure(petAbilityDecay(c.tables, c.state, pet) === 0, 'Suppressed pet cannot evolve', ErrorCode.PetRankUpFail)
        const plan = planPetEvolution(c.tables, c.state, pet, c.randomInt),
            bag = new Map()
        for (const cost of plan.costs) {
            if (cost.itemtype === 3) {
                const count = (bag.get(cost.itemid) ?? 0) + cost.itemnum
                ensure(
                    Number.isSafeInteger(count) && count <= 0xffffffff,
                    'Pet evolution cost overflow',
                    ErrorCode.GameConfig,
                )
                bag.set(cost.itemid, count)
            } else spendCurrency(c.state, cost.itemid, cost.itemnum)
        }
        spend(c.state, bag, plan.gold, c.now)
        // Preserve trained but no-longer-active labor/talent profiles as server
        // history. Never recreate the owned instance or reroll its aptitudes/DNA.
        c.state.petEvolutionProfiles ??= {}
        const profiles = (c.state.petEvolutionProfiles[pet.guid] ??= {})
        profiles[plan.from] = {
            inherent_skills: structuredClone(pet.inherent_skills ?? []),
            labor_infos: structuredClone(pet.labor_infos ?? []),
            talent_id: [...(pet.talent_id ?? [])],
        }
        const wasRideable = availablePetMount(c.tables, c.state, pet)
        Object.assign(pet, plan.update)
        c.state.petEvolutionHistory ??= {}
        const history = (c.state.petEvolutionHistory[pet.guid] ??= [])
        history.push({ from: plan.from, to: plan.to, time: c.now })
        recordPetAcquisition(c.tables, c.state, plan.to)
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
        observePermanentPetAcquisition(c.state, pet, PetAcquisitionSource.Evolve)
        // Evolution keeps the instance GUID. Let the normal post-grant path
        // publish 6565 after the evolved profile, including any new wheel slot.
        if (!wasRideable && availablePetMount(c.tables, c.state, pet)) c.evolvedMount = pet
        return {}
    })
}
