import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { mutationPolicy } from '../pet-mutation-policy.js'
import { generateMutation, confirmMutation } from '../pet-mutation.js'

// Not registered by the current service. Explicit private fixtures exercise the
// actual protocol/Store path while client lifecycle release gates stay open.
export function registerPetMutations(on, tables, { privateEnabled = false } = {}) {
    if (!privateEnabled) return false
    ensure(mutationPolicy().userApproved === true, 'Mutation local rules are not approved', ErrorCode.FunctionClosed)
    on('UseMutationTimes', (c, r) => {
        const guid = String(r.pet_guid ?? '0')
        const result = generateMutation(tables, c.state, guid, c.randomInt, c.now)
        // A full genome only opens the comparison panel. Its candidate
        // must not affect the actor until the player accepts it.
        c.petGrowth = { guid, attributesChanged: result.kind === 'append' }
        return {}
    })
    on('ChoseMutation', (c, r) => {
        const guid = String(r.pet_guid ?? '0')
        const result = confirmMutation(tables, c.state, guid, r.is_accept ?? false, c.now)
        // LOCAL: use the same module-first sync as a full-slot fruit swap.
        // This does not prove live passive removal on the client.
        const replaced = result.kind === 'accepted'
        c.petGrowth = { guid, attributesChanged: replaced, replaceGene: replaced }
        return {}
    })
    return true
}
