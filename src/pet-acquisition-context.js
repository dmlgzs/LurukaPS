import { AsyncLocalStorage } from 'node:async_hooks'

const requests = new AsyncLocalStorage()
// Current catalogAction.lua ESource. These label presentation, not eligibility
// or a second reward operation; producer facts still own acquisition counting.
export const PetAcquisitionSource = Object.freeze({
    None: 0,
    StarSoul: 1,
    Hatch: 2,
    Evolve: 3,
    Item: 4,
    MonsterSurvey: 5,
    GM: 6,
    Ops: 7,
})

// Only actual runtime creation/evolution writers produce facts. Loading old
// inventory or constructing a trusted test checkpoint never implies a new gain.
export function withPetAcquisitionRequest(action, source = PetAcquisitionSource.None) {
    const active = requests.getStore()
    if (active?.active) {
        if (source === PetAcquisitionSource.None) return action()
        const previous = active.source
        active.source = source
        try {
            return action()
        } finally {
            active.source = previous
        }
    }
    const scope = { active: true, states: new WeakMap(), source }
    return requests.run(scope, () => {
        try {
            return action()
        } finally {
            scope.active = false
        }
    })
}

export function observePermanentPetAcquisition(state, pet, source = undefined) {
    const scope = requests.getStore()
    if (!scope?.active || pet.type !== 1 || pet.trail || pet.trial || pet.is_trial || pet.abyss) return
    let events = scope.states.get(state)
    if (!events) scope.states.set(state, (events = new Map()))
    const guid = String(pet.guid),
        configId = pet.config_id,
        key = `${guid}:${configId}`,
        selected =
            source === undefined || (source === PetAcquisitionSource.Item && scope.source === PetAcquisitionSource.GM)
                ? scope.source
                : source,
        previous = events.get(key)
    // The factory can precede a specific catch/hatch producer. Enrich that same
    // event rather than append a second gain, or downgrade an explicit source.
    events.set(key, {
        guid,
        configId,
        source: selected === PetAcquisitionSource.None && previous ? previous.source : selected,
    })
}

export function takePermanentPetAcquisitions(state) {
    const scope = requests.getStore()
    if (!scope?.active) return []
    const events = scope.states.get(state)
    scope.states.delete(state)
    return events ? [...events.values()] : []
}
