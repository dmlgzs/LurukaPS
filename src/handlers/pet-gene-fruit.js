import { ErrorCode } from '../error-codes.js'
import { editPet } from '../roster-draft.js'
import { ensure } from './common.js'
import { planGeneFruit } from '../pet-gene-fruit.js'
import { petInActiveNpcDuel } from '../npc-kibo-duel.js'
import { petFavorPlan, applyPetFavorPlan } from '../pet-favor.js'
import { spend } from '../inventory.js'
import { recordSuccessfulPetFruitUse } from '../pet-fruit-use-progress.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'
export function registerGeneFruit(on) {
    on('UseGeneFruitReq', (c, r) => {
        requirePlayerOutOfBattle(c, 1015)
        const pet = editPet(c.state, String(r.pet_id))
        ensure(pet, 'Pet is not owned', ErrorCode.PetNotExist)
        ensure(!pet.trial && !pet.trail, 'Temporary pet cannot be fed', ErrorCode.InvalidArgument)
        ensure(!petInActiveNpcDuel(c.state, pet.guid), 'Pet is in the active duel roster', ErrorCode.PetInBattle)
        const plan = planGeneFruit(c.tables, c.state, pet, r),
            favor = petFavorPlan(c.tables, c.state, pet, plan.favor, 162, c.now)
        spend(c.state, new Map([[r.item_id, 1]]), 0, c.now)
        pet.gene_infos = plan.genes
        pet.gene_state = Math.max(pet.gene_state ?? 0, Math.ceil(plan.genes.length / 2))
        pet.grade = plan.grade
        applyPetFavorPlan(c.state, pet, favor)
        recordSuccessfulPetFruitUse(c.tables, c.state, pet, new Map([[r.item_id, 1]]), 'gene')
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
        // Explicit slots replace a full gene list. Appending to an empty
        // slot keeps the existing profile-first notification contract.
        c.petGrowth = {
            guid: pet.guid,
            replaceGene: !!r.slot_pos,
            favorChanged: favor.levels > 0,
            attributesChanged: true,
        }
        return {}
    })
}
