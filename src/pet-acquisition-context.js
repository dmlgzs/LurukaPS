import { AsyncLocalStorage } from 'node:async_hooks'

const requests = new AsyncLocalStorage()

// Only actual runtime creation/evolution writers produce facts. Loading old
// inventory or constructing a trusted test checkpoint never implies a new gain.
export function withPetAcquisitionRequest(action) {
    if (requests.getStore()?.active) return action()
    const scope = { active: true, states: new WeakMap() }
    return requests.run(scope, () => {
        try {
            return action()
        } finally {
            scope.active = false
        }
    })
}

export function observePermanentPetAcquisition(state, pet) {
    const scope = requests.getStore()
    if (!scope?.active || pet.type !== 1 || pet.trail || pet.trial || pet.is_trial || pet.abyss) return
    let events = scope.states.get(state)
    if (!events) scope.states.set(state, (events = new Map()))
    const guid = String(pet.guid),
        configId = pet.config_id
    events.set(`${guid}:${configId}`, { guid, configId })
}

export function takePermanentPetAcquisitions(state) {
    const scope = requests.getStore()
    if (!scope?.active) return []
    const events = scope.states.get(state)
    scope.states.delete(state)
    return events ? [...events.values()] : []
}
