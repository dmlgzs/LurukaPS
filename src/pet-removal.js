import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { detachDisplayedPets } from './home-pet-show-state.js'
import { cancelRemovedMutationPet } from './pet-mutation-state.js'
import { migratePetPresetWire } from './pet-guid-preset-wire.js'
import { lockedNpcDuels } from './kibo-duel-progress.js'

// 10740 and the type-6 manager in 5008 feed separate client caches.
// Only edit future formations. The active match has a separate snapshot
// and its members are protected by the caller before any removal.
function detachDuelPets(c, ids) {
    const state = c.state
    const changes = []
    for (const group of Object.values(readDraftField(state, 'kiboDuelGroups') ?? {})) {
        const removed = (p) => !p.is_trial && (ids.has(String(p.id)) || ids.has(String(p.guid)))
        if (!group.pet_guids?.some(removed)) continue
        const pet_guids = group.pet_guids.map((p) => (removed(p) ? { id: '0', guid: '0', is_trial: false } : p))
        const next = { ...group, pet_guids }
        state.kiboDuelGroups[group.slot] = next
        changes.push(next)
    }
    if (ids.has(state.kiboDuelFirstGuid)) {
        delete state.kiboDuelFirstGuid
        delete state.kiboDuelFirstConfirmedAt
    }
    const managers = readDraftField(readDraftBranch(state, 'player'), 'group_mgrs') ?? []
    const index = managers.findIndex((row) => row.type === 6)
    const arena = managers[index]
    let mapping, changed
    for (const [i, group] of (arena?.groups ?? []).entries()) {
        if (!group.pet_duel_group_info) continue
        mapping ??= Object.fromEntries(Array.from(ids, (id) => [id, '0']))
        const wire = migratePetPresetWire(c.presetCodec ?? c.protocol, group.pet_duel_group_info, mapping)
        if (wire === group.pet_duel_group_info) continue
        changed ??= state.player.group_mgrs[index]
        changed.groups[i].pet_duel_group_info = wire
    }
    if (changed) c.pushBefore('CSProtoSyncPlayerData', { group_mgrs: [changed] })
    if (changes.length)
        c.pushBefore('CSProtoKiboDuelGroupInfoSync', {
            use_slot: state.kiboDuelSlot ?? 1,
            groups: changes,
            locked_kibo_duel: lockedNpcDuels(c.tables, state),
        })
}

// A permanent removal ends the instance's recovery clock. Unequipping
// must keep it paused for a later rebind. Copy only dictionaries with a hit.
function detachBattlePets(state, ids) {
    const combat = readDraftBranch(state, 'combat')
    if (!combat) return
    const withoutRemoved = (rows) => {
        if (!rows) return
        let next
        for (const id of ids) {
            if (!Object.hasOwn(rows, id)) continue
            next ??= { ...rows }
            delete next[id]
        }
        return next
    }
    for (const key of ['friendlyPets', 'entities', 'petSp', 'energyRemainders', 'energyNaturalRemainders']) {
        const next = withoutRemoved(readDraftField(combat, key))
        if (next) state.combat[key] = next
    }
    const cooldowns = readDraftField(combat, 'heroCooldowns')
    if (!cooldowns) return
    const actors = withoutRemoved(cooldowns.actors)
    const pending = withoutRemoved(cooldowns.pending_charges)
    if (actors || pending)
        state.combat.heroCooldowns = {
            ...cooldowns,
            ...(actors && { actors }),
            ...(pending && { pending_charges: pending }),
        }
}

// Selection, spending and refunds remain specific to release, training or delivery.
export function removeOwnedPets(c, ids) {
    const state = c.state
    detachDuelPets(c, ids)
    detachBattlePets(state, ids)
    if (detachDisplayedPets(c, [...ids])) state.homeRevision = (state.homeRevision ?? 0) + 1
    state.pets = state.pets.filter((pet) => !ids.has(String(pet.guid)))
    for (const id of ids) {
        if (state.hatchAptitudeOrigins) delete state.hatchAptitudeOrigins[id]
        cancelRemovedMutationPet(state, id, c.now)
    }
    state.petRevision = (state.petRevision ?? 0) + 1
}
