import defaults from '../configs/home-meal-animation.json' with { type: 'json' }
import { petView } from './roster-draft.js'
import { petSyncPresentation } from './pet-model-presentation.js'

// A temporary wire projection only. Neither the worker nor the table is reserved.
const pending = new WeakMap()
function packet(game, state, links) {
    const pets = []
    for (const pet of petView(state)) {
        if (!links.has(pet.guid)) continue
        const table = links.get(pet.guid)
        if (table && (!pet.work_build || pet.work_pause || pet.canteen_id)) continue
        pets.push({ ...pet, canteen_id: table || pet.canteen_id || 0 })
    }
    if (!pets.length) return []
    const data = petSyncPresentation(game.tables, state, { pet_infos: { pets } }, game.protocol, { profilesOnly: true })
    return [game.packet('CSProtoPetInfoSync', data)]
}
export function mealPackets(game, state, session, now, meals, options) {
    const notices = []
    const policy = game.mealAnimation ?? defaults
    const animate =
        policy.enabled &&
        session?.entered &&
        state.world.map_id === Number(game.tables.get('game').find((r) => r.title === 'HOME_ID')?.value)
    const links = animate ? new Map() : null
    for (const { pet_guid, food_id, buildGuid, at } of meals.values()) {
        // A login may leave earlier work for the first online ticks. Keep
        // its billing, but don't replay an offline meal or table movement.
        if (at < session?.homeMealStart) continue
        notices.push(game.packet('CSProtoPetEatingFinishNotify', { pet_guid, food_id }, options))
        if (links && buildGuid && !links.has(pet_guid)) links.set(pet_guid, buildGuid)
    }
    if (!links?.size) return notices
    const move = packet(game, state, links)
    if (move.length) {
        const ends = pending.get(session) ?? new Map()
        for (const guid of links.keys()) ends.set(guid, now + policy.displaySeconds)
        pending.set(session, ends)
    }
    return [...move, ...notices]
}
export function finishMealAnimations(game, session, packets) {
    const ends = session && pending.get(session)
    if (!ends) return packets
    const now = game.clock(),
        links = new Map()
    for (const [guid, deadline] of ends) if (deadline <= now) links.set(guid, 0)
    if (!links.size) return packets
    const updates = game.store.read(session.id, (state) => packet(game, state, links), { cacheKey: session })
    for (const guid of links.keys()) ends.delete(guid)
    if (!ends.size) pending.delete(session)
    return packets.concat(updates)
}
