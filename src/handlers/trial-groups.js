import { invalidateTrackedHeroes, invalidateMedicineContext, reconcileMedicineContext } from '../medicine-state.js'
import { ErrorCode } from '../error-codes.js'
import { taskOverrideNodeIds } from '../task-action-data.js'
import { trialSoulEssence, trialOrnaments, trialRuneIds } from '../trial-equipment.js'
import { TaskGraphs, asList, nodeConditions } from '../tasks.js'
import { ensure, manager, group } from './common.js'
import { syncBattle } from '../battle.js'
import { hydrateTrialPet } from '../trial-pet-hydration.js'
import { retireTrialActors, temporaryHeroes, temporaryPets } from '../trial-actors.js'
import { mainHeroConfigId } from '../main-hero.js'
import { currentTrialAdmission, currentTrialPetSlots } from '../current-trial-request-policy.js'
export function trialPayload(state) {
    return {
        trial_heros: [...temporaryHeroes(state), ...(state.cultTrialPreparation?.heroes ?? [])].filter((x) => !x.abyss),
        trial_pets: [...temporaryPets(state), ...(state.cultTrialPreparation?.pets ?? [])].filter((x) => !x.abyss),
    }
}
export function refreshTrialPetBindings(state) {
    const heroes = [...state.player.heros_info.heros, ...(state.trialGroup?.heroes ?? [])],
        expected = new Map(),
        pets = new Map((state.trialGroup?.pets ?? []).map((p) => [p.guid, p]))
    const active = state.trialGroup && manager(state).groups.find((g) => g.id === 0)
    for (const slot of active?.heros ?? []) {
        const pet = pets.get(slot.pet_id)
        if (pet && slot.hero_id && slot.hero_id !== '0') {
            expected.set(slot.hero_id, pet.guid)
            pet.hero_id = slot.hero_id
        }
    }
    let changed = false
    for (const hero of heroes) {
        const id = expected.get(hero.guid) ?? '0'
        if (hero.trial_pet !== id) {
            hero.trial_pet = id
            changed = true
        }
    }
    return changed
}
// The middle 24 bits are the pet_customized row ID. Client GetUuid2ConfigId
// looks that ID up directly; adding 0x800000 made row 102 appear as 8388710.
const trialPetGuid = (account, id) => ((9n << 56n) | (BigInt(id) << 32n) | BigInt(account)).toString()
const trialHeroGuid = (account, id) => ((5n << 56n) | (BigInt(id) << 32n) | BigInt(account)).toString()
function trialHeroConfigId(tables, config, state) {
    // Main-avatar interim rows use a male prototype. FormationUtil retains the
    // player's real avatar, so the hero ID must match its sex or clothingAstF/M
    // has no animation mapping (199002 + female clothes10001 was empty).
    if (config.heroType === 1 && [mainHeroConfigId(tables, 1), mainHeroConfigId(tables, 2)].includes(config.heroId))
        return mainHeroConfigId(tables, state.player.basic_info.wardrobe?.sex ?? state.player.basic_info.sex)
    return config.heroId
}

export function repairTrialActorGuids(tables, state) {
    const trial = state.trialGroup
    if (!trial) return false
    const account = state.player.basic_info.id,
        m = manager(state)
    let changed = false
    for (let index = 0; index < (trial.heroes ?? []).length; index++) {
        const hero = trial.heroes[index],
            interimId = trial.ids[index]
        const config = tables.find('hero_interim', interimId)
        if (!config) continue
        const configId = trialHeroConfigId(tables, config, state)
        if (![config.heroId, configId].includes(hero.conf_id)) continue
        if (hero.conf_id !== configId) {
            invalidateTrackedHeroes(state, [hero.guid], 'trial-config-repair')
            hero.conf_id = configId
            changed = true
        }
        const old = hero.guid,
            correct = trialHeroGuid(account, interimId)
        if (old === correct) continue
        invalidateTrackedHeroes(state, [old, correct], 'trial-guid-repair')
        hero.guid = correct
        for (const g of m.groups) {
            if (g.control === old) g.control = correct
            for (const slot of g.heros) if (slot.hero_id === old) slot.hero_id = correct
        }
        for (const pet of trial.pets ?? []) if (pet.hero_id === old) pet.hero_id = correct
        if (state.world.control_ready === old) state.world.control_ready = correct
        const combat = state.combat
        if (combat) {
            for (const field of ['entities', 'skills', 'breakValues', 'shields'])
                if (combat[field]) delete combat[field][old]
            for (const [key, bullet] of Object.entries(combat.bullets ?? {}))
                if (bullet.unit_id === old) delete combat.bullets[key]
        }
        changed = true
    }
    for (const pet of trial.pets ?? []) {
        const old = pet.guid,
            encoded = Number((BigInt(old) >> 32n) & 0xffffffn),
            interimId = encoded >= 0x800000 ? encoded - 0x800000 : encoded
        const correct = trialPetGuid(account, interimId)
        const hydrated = hydrateTrialPet(tables, interimId, correct, pet)
        if (JSON.stringify(pet) !== JSON.stringify(hydrated)) {
            Object.assign(pet, hydrated)
            changed = true
        }
        if (old === correct) continue
        pet.guid = correct
        for (const g of m.groups) for (const slot of g.heros) if (slot.pet_id === old) slot.pet_id = correct
        for (const hero of trial.heroes ?? []) if (hero.pet_id === old) hero.pet_id = correct
        const combat = state.combat
        if (combat) {
            for (const field of ['entities', 'skills', 'breakValues', 'shields', 'petPresentation'])
                if (combat[field]) {
                    delete combat[field][old]
                }
            for (const [key, bullet] of Object.entries(combat.bullets ?? {}))
                if (bullet.unit_id === old) delete combat.bullets[key]
            for (const [key, element] of Object.entries(combat.elements ?? {}))
                if (element.tar_id === old || element.buff?.creator_id === old) delete combat.elements[key]
        }
        changed = true
    }
    return changed
}
export function isPreviousTrialActor(state, id) {
    const trial = state.trialGroup
    if (!trial) return false
    return (
        manager(state)
            .groups.find((g) => g.id === trial.previous_group)
            ?.heros.some((h) => h.hero_id === id) ?? false
    )
}
const emptySlot = () => ({ hero_id: '0', pet_id: '0' })
const graphCaches = new WeakMap()
export function restoreMixedTrialGroup(tables, state) {
    const trial = state.trialGroup
    if (!trial) return false
    const repaired = repairTrialActorGuids(tables, state)
    const m = manager(state),
        active = m.groups.find((g) => g.id === 0),
        original = m.groups.find((g) => g.id === trial.previous_group)
    if (!active || !original) return refreshTrialPetBindings(state) || repaired
    let forced = trial.force
    if (forced === undefined) {
        let graphs = graphCaches.get(tables)
        if (!graphs) {
            graphs = new TaskGraphs(tables)
            graphCaches.set(tables, graphs)
        }
        const task = state.tasks.find((t) => t.task_id === trial.task_id),
            controller =
                task &&
                graphs
                    .get(task.task_id)
                    .controllers.find(
                        (row) =>
                            row.__type_TaskTeamController &&
                            task.nodes.some((n) => taskOverrideNodeIds(row).includes(n.node_id)),
                    )
        forced = !!controller?.__type_TaskTeamController?.isForceChange
    }
    if (forced) return refreshTrialPetBindings(state) || repaired
    const maxSlots = trial.story_campaign ? 4 : 3
    const positions = structuredClone(original.heros),
        used = new Set()
    for (let index = 0; index < (trial.heroes ?? []).length; index++) {
        const hero = trial.heroes[index],
            requested = trial.heroSlots?.[trial.ids[index]] ?? -1
        let pos =
            requested >= 0
                ? requested
                : positions.findIndex((slot, i) => !used.has(i) && (!slot.hero_id || slot.hero_id === '0'))
        if (pos < 0 && positions.length < maxSlots) pos = positions.length
        if (pos < 0)
            for (let i = positions.length - 1; i >= 0; i--)
                if (!used.has(i) && positions[i].hero_id !== original.control) {
                    pos = i
                    break
                }
        if (pos < 0)
            for (let i = positions.length - 1; i >= 0; i--)
                if (!used.has(i)) {
                    pos = i
                    break
                }
        ensure(pos >= 0 && pos < maxSlots && !used.has(pos), 'Trial formation has no free slot')
        while (positions.length <= pos) positions.push(emptySlot())
        positions[pos] = { ...positions[pos], hero_id: hero.guid }
        used.add(pos)
    }
    const pets = new Set((trial.pets ?? []).map((p) => p.guid))
    for (let index = 0; index < active.heros.length && index < maxSlots; index++) {
        const petId = active.heros[index].pet_id
        if (!pets.has(petId)) continue
        while (positions.length <= index) positions.push(emptySlot())
        positions[index].pet_id = petId
        const pet = trial.pets.find((p) => p.guid === petId)
        pet.hero_id = positions[index].hero_id
    }
    const control = positions.some((h) => h.hero_id === active.control)
        ? active.control
        : (trial.heroes?.[0]?.guid ?? '0')
    const changed =
        JSON.stringify(active.heros) !== JSON.stringify(positions) || active.control !== control || m.cur_group !== 0
    if (changed) {
        active.heros = positions
        reconcileMedicineContext(state)
        active.control = control
        m.cur_group = 0
        m.src = 0
    }
    return refreshTrialPetBindings(state) || changed || repaired
}
export function expireTaskTrialGroup(tables, state) {
    const trial = state.trialGroup
    if (!trial) return false
    let graphs = graphCaches.get(tables)
    if (!graphs) {
        graphs = new TaskGraphs(tables)
        graphCaches.set(tables, graphs)
    }
    const task = state.tasks.find((t) => t.task_id === trial.task_id)
    const storyTrial =
        trial.story_campaign &&
        state.storyCampaign?.map_id === state.world.map_id &&
        task?.nodes.some((node) =>
            nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).some(
                (condition) =>
                    condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData?.dungeonId ===
                    state.storyCampaign.dungeon_id,
            ),
        ) &&
        trial.ids.every((id) =>
            String(
                tables.find('dungeon_scene', state.world.map_id)?.[trial.scene_trial_field ?? 'extraTrialGroup'] ?? '',
            )
                .split('|')
                .some((entry) => Number(entry.split('#')[0]) === id),
        )
    const teachingTrial =
        !trial.current_group_id &&
        trial.story_campaign &&
        state.storyCampaign?.teaching_id === trial.task_id &&
        state.storyCampaign.map_id === state.world.map_id &&
        trial.ids.every((id) =>
            String(tables.find('dungeon_scene', state.world.map_id)?.[trial.scene_trial_field ?? 'trailGroup'] ?? '')
                .split('|')
                .some((entry) => Number(entry.split('#')[0]) === id),
        )
    const valid = trial.current_group_id
        ? !!currentTrialAdmission(tables, state, trial.current_group_id)
        : teachingTrial ||
          storyTrial ||
          (task &&
              graphs.get(task.task_id).controllers.some((controller) => {
                  const d = controller.__type_TaskTeamController
                  return (
                      d &&
                      asList(d.stateScene).includes(state.world.map_id) &&
                      task.nodes.some((n) => taskOverrideNodeIds(controller).includes(n.node_id)) &&
                      trial.ids.every((id) => asList(d.teamMemberList).some((m) => m.memberId === id))
                  )
              }))
    if (valid) {
        manager(state).src = 0
        return false
    }
    const m = manager(state)
    retireTrialActors(state, [...(trial.heroes ?? []), ...(trial.pets ?? [])])
    m.groups = m.groups.filter((g) => g.id !== 0)
    m.cur_group = trial.previous_group
    m.src = 0
    delete state.trialGroup
    refreshTrialPetBindings(state)
    return true
}
function attachTrialPets(c, tables, trial, positions, requested) {
    const unique = new Map()
    for (const item of requested) {
        ensure(
            Number.isInteger(item.pos) && item.pos >= 0 && item.pos < 3 && Number.isInteger(item.id) && item.id > 0,
            'Invalid trial pet slot',
        )
        ensure(!unique.has(item.id) || unique.get(item.id) === item.pos, 'Conflicting trial pet positions')
        unique.set(item.id, item.pos)
    }
    ensure(unique.size <= 3, 'Too many trial pets')
    const pets = [...(trial.pets ?? [])],
        petIds = [...(trial.petIds ?? [])]
    for (const [id, pos] of unique) {
        while (positions.length <= pos) positions.push(emptySlot())
        const guid = trialPetGuid(c.id, id)
        const existing = pets.find((pet) => pet.guid === guid)
        const hydrated = hydrateTrialPet(tables, id, guid, existing)
        hydrated.hero_id = positions[pos].hero_id || '0'
        if (existing) Object.assign(existing, hydrated)
        else pets.push(hydrated)
        if (!petIds.includes(id)) petIds.push(id)
        positions[pos].pet_id = guid
    }
    trial.pets = pets
    trial.petIds = petIds
}
export function registerTrialGroups(on, tables) {
    // Task ChangeTrialFormation needs ACK first to arm its event listeners.
    // Dungeon TrialFormationSPC instead treats ACK as loading complete; its
    // new actors and active group must be installed before that callback runs.
    // Attribute/skill caches precede TrialDatas because it can recreate entities.
    // A scene-owned battle FSM still uses ChangeTrialFormation's ACK-first
    // callback. Formation lifetime and the requesting consumer are distinct.
    const publish = (
        c,
        sceneTrial = c.state.trialGroup?.story_campaign && c.state.trialGroup.current_source !== 'battle-fsm',
        newTrialActors = null,
    ) => {
        const output = sceneTrial ? { ...c, push: c.pushBefore } : c
        refreshTrialPetBindings(c.state)
        const roster = trialPayload(c.state),
            actorIds = new Set([
                ...group(c.state).heros.flatMap((slot) => [slot.hero_id, slot.pet_id]),
                ...roster.trial_heros.map((hero) => hero.guid),
                ...roster.trial_pets.map((pet) => pet.guid),
            ])
        // Repeatable FSM actions still need ACK plus actor/formation readiness.
        // Unrelated reserve pets have no role in that consumer's cache.
        syncBattle(output, { actorIds, newTrialActors, ...(newTrialActors && { heroSyncReason: 0, petSyncReason: 0 }) })
        output.push('CSProtoTrialDatas', roster)
        output.push('CSProtoSyncPlayerData', { heros_info: c.state.player.heros_info })
        output.push('CSProtoSyncPlayerData', { group_mgrs: c.state.player.group_mgrs })
    }
    const graphs = new TaskGraphs(tables),
        rows = tables.get('hero_interim'),
        configs = new Map(rows.map((r) => [r.id, r]))
    on('TrialGroupChange', (c, r) => {
        const m = manager(c.state),
            existing = c.state.trialGroup
        let currentAdmission = null
        if (r.open && r.trial_id) {
            ensure(
                !(r.trial_heros?.length || r.trial_pets?.length || r.trial_control?.id),
                'Current trial request cannot supply a client roster',
            )
            currentAdmission = currentTrialAdmission(tables, c.state, r.trial_id)
            ensure(currentAdmission, 'Current trial group is not admitted by this scene or task')
            r = {
                ...r,
                force: currentAdmission.roster.force,
                trial_heros: currentAdmission.roster.heroes,
                trial_pets: currentAdmission.roster.pets,
                ...(currentAdmission.roster.controlId
                    ? { trial_control: { id: currentAdmission.roster.controlId } }
                    : {}),
            }
        } else if (existing?.current_group_id) {
            ensure(!r.open, 'Current trial formation requires its configured trial_id')
            ensure(
                !r.trial_id || r.trial_id === existing.current_group_id,
                'Current trial close group does not match active formation',
            )
            r = { ...r, force: existing.force, trial_heros: existing.ids.map((id) => ({ id })), trial_pets: [] }
        }
        if (existing) restoreMixedTrialGroup(tables, c.state)
        if (!r.open) {
            if (!existing) return {}
            const removePets = [...new Set((r.trial_pets ?? []).map((x) => x.id))]
            if (removePets.length && !(r.trial_heros ?? []).length && !r.force) {
                ensure(
                    removePets.every((id) => (existing.petIds ?? []).includes(id)),
                    'Unknown trial removal',
                )
                const removed = new Set(removePets.map((id) => trialPetGuid(c.id, id)))
                retireTrialActors(
                    c.state,
                    (existing.pets ?? []).filter((p) => removed.has(p.guid)),
                )
                existing.pets = (existing.pets ?? []).filter((p) => !removed.has(p.guid))
                existing.petIds = (existing.petIds ?? []).filter((id) => !removePets.includes(id))
                const active = m.groups.find((g) => g.id === 0),
                    original = m.groups.find((g) => g.id === existing.previous_group)
                if (active)
                    active.heros.forEach((slot, index) => {
                        if (removed.has(slot.pet_id)) slot.pet_id = original?.heros[index]?.pet_id ?? '0'
                    })
                publish(c)
                return {}
            }
            ensure(
                r.force ||
                    ((r.trial_heros ?? []).length > 0 &&
                        existing.ids.every((id) => r.trial_heros.some((x) => x.id === id))),
                'Unknown trial removal',
            )
            retireTrialActors(c.state, [...(existing.heroes ?? []), ...(existing.pets ?? [])])
            m.groups = m.groups.filter((g) => g.id !== 0)
            m.cur_group = existing.previous_group
            m.src = 0
            delete c.state.trialGroup
            publish(c, existing.story_campaign)
            return {}
        }
        const requested = r.trial_heros ?? [],
            // The client includes id=0 as an empty pet slot in chapter 6200.
            requestedPets = (r.trial_pets ?? []).filter((item) => item.id > 0)
        if (!requested.length && requestedPets.length) {
            ensure(
                existing &&
                    requestedPets.length <= 6 &&
                    (existing.task_id === c.state.tasks.find((t) => t.task_id === existing.task_id)?.task_id ||
                        existing.task_id === c.state.storyCampaign?.teaching_id),
                'Trial pet requires an active trial task',
            )
            const active = m.groups.find((g) => g.id === 0)
            ensure(active, 'Temporary trial group unavailable')
            const positions = structuredClone(active.heros)
            attachTrialPets(c, tables, existing, positions, requestedPets)
            active.heros = positions
            publish(c)
            return {}
        }
        ensure(
            requested.length > 0 && requested.length <= 3 && requestedPets.length <= 6,
            'Unsupported trial formation shape',
        )
        const storyTask =
            c.state.storyCampaign?.map_id === c.state.world.map_id &&
            c.state.tasks.find((task) =>
                task.nodes.some((node) =>
                    nodeConditions(graphs.get(task.task_id).nodes.get(node.node_id)).some(
                        (condition) =>
                            condition.__type_TaskConditionBaseData?.__type_TaskCondDungeonData?.dungeonId ===
                            c.state.storyCampaign.dungeon_id,
                    ),
                ),
            )
        const teachingTask =
            c.state.storyCampaign?.map_id === c.state.world.map_id && c.state.storyCampaign.teaching_id
                ? { task_id: c.state.storyCampaign.teaching_id }
                : null
        const story = currentAdmission?.source === 'scene' || !!(storyTask || teachingTask)
        const sceneTrialField = r.force ? 'trailGroup' : 'extraTrialGroup'
        const maxSlots = story && !r.force ? 4 : 3
        ensure(
            new Set(requested.map((x) => x.id)).size === requested.length &&
                requested.every((x) => Number.isInteger(x.pos) && x.pos >= -1 && x.pos < maxSlots),
            'Invalid trial slots',
        )
        const candidates = []
        if (currentAdmission)
            candidates.push({
                task: { task_id: currentAdmission.taskId },
                data: { isForceChange: currentAdmission.roster.force },
                members: currentAdmission.roster.heroes.map((hero) => ({ memberId: hero.id })),
            })
        for (const task of currentAdmission ? [] : c.state.tasks) {
            const graph = graphs.get(task.task_id)
            for (const controller of graph.controllers) {
                const data = controller.__type_TaskTeamController
                if (
                    !data ||
                    !asList(data.stateScene).includes(c.state.world.map_id) ||
                    !task.nodes.some((n) => taskOverrideNodeIds(controller).includes(n.node_id))
                )
                    continue
                const members = asList(data.teamMemberList)
                if (requested.every((r) => members.some((v) => v.memberId === r.id)))
                    candidates.push({ task, data, members })
            }
        }
        if (story && !currentAdmission) {
            const task = storyTask || teachingTask
            const scene = tables.find('dungeon_scene', c.state.world.map_id)
            const members = String(scene?.[sceneTrialField] ?? '')
                .split('|')
                .map((entry) => ({ memberId: Number(entry.split('#')[0]) }))
                .filter((entry) => entry.memberId > 0)
            if (requested.every((entry) => members.some((member) => member.memberId === entry.id)))
                candidates.push({ task, data: { isForceChange: r.force ? 1 : 0 }, members })
        }
        ensure(candidates.length === 1, 'Trial formation does not match active task')
        const active = candidates[0]
        ensure(!!r.force === !!active.data.isForceChange, 'Trial replacement mode mismatch')
        const heroes = requested.map((item) => {
            const cfg = configs.get(item.id)
            ensure(cfg && tables.find('hero', cfg.heroId), 'Unknown trial hero', ErrorCode.HeroNotExist)
            trialSoulEssence(tables, cfg)
            trialOrnaments(tables, cfg)
            const guid = trialHeroGuid(c.id, cfg.id)
            return {
                guid,
                conf_id: trialHeroConfigId(tables, cfg, c.state),
                hero_lv: cfg.level,
                hero_exp: 0,
                hero_rank: cfg.rank,
                rune_ids: trialRuneIds(tables, cfg, trialHeroConfigId(tables, cfg, c.state)),
                hero_star: cfg.starLevel,
                hero_grade: cfg.gradeLevel,
                system_skill_levels: String(cfg.skilllevel).split('|').map(Number),
                trail: true,
                type: cfg.heroType,
                wguid: 0,
                pet_id: '0',
                favorability_lv: 1,
            }
        })
        const original = existing ? m.groups.find((g) => g.id === existing.previous_group) : group(c.state)
        ensure(original, 'Original formation unavailable')
        ensure(!existing || existing.task_id === active.task.task_id, 'Trial task changed')
        // Current trial_id selects a complete table-defined roster. A smaller
        // forced group must remove old slots; a mixed group starts from the
        // saved owned formation rather than accumulating earlier trial actors.
        const positions = currentAdmission
            ? r.force
                ? []
                : structuredClone(original.heros)
            : existing
              ? structuredClone(m.groups.find((g) => g.id === 0)?.heros ?? [])
              : r.force
                ? []
                : structuredClone(original.heros)
        const occupied = new Set()
        const resolvedHeroSlots = new Map()
        requested.forEach((item, index) => {
            let resolved = item.pos
            if (resolved < 0) {
                resolved = positions.findIndex((x, i) => !occupied.has(i) && x.hero_id === heroes[index].guid)
                if (resolved < 0)
                    resolved = positions.findIndex((x, i) => !occupied.has(i) && (!x.hero_id || x.hero_id === '0'))
                if (resolved < 0 && positions.length < maxSlots) resolved = positions.length
                if (resolved < 0)
                    for (let i = positions.length - 1; i >= 0; i--)
                        if (!occupied.has(i) && positions[i].hero_id !== original.control) {
                            resolved = i
                            break
                        }
                if (resolved < 0)
                    for (let i = positions.length - 1; i >= 0; i--)
                        if (!occupied.has(i)) {
                            resolved = i
                            break
                        }
            }
            ensure(resolved >= 0 && resolved < maxSlots && !occupied.has(resolved), 'Trial formation has no free slot')
            while (positions.length <= resolved) positions.push(emptySlot())
            positions[resolved] = { ...positions[resolved], hero_id: heroes[index].guid }
            occupied.add(resolved)
            resolvedHeroSlots.set(item.id, resolved)
        })
        const previousControl = existing ? m.groups.find((g) => g.id === 0)?.control : null
        let control = positions.some((h) => h.hero_id === previousControl) ? previousControl : heroes[0].guid
        if (r.trial_control?.id) {
            const idx = requested.findIndex((x) => x.id === r.trial_control.id)
            ensure(idx >= 0, 'Trial control not in formation')
            control = heroes[idx].guid
        }
        if (!existing) invalidateMedicineContext(c.state, 'trial-new-registration', c.now)
        else {
            const prior = new Map(existing.heroes.map((hero) => [hero.guid, hero]))
            invalidateTrackedHeroes(
                c.state,
                heroes
                    .filter((hero) => !prior.has(hero.guid) || prior.get(hero.guid).conf_id !== hero.conf_id)
                    .map((hero) => hero.guid),
                'trial-registration-replacement',
                c.now,
            )
        }
        const currentPetIds = new Set(requestedPets.map((item) => item.id)),
            currentPetGuids = new Set([...currentPetIds].map((id) => trialPetGuid(c.id, id)))
        c.state.trialGroup = {
            previous_group: existing?.previous_group ?? m.cur_group,
            task_id: active.task.task_id,
            ids: requested.map((x) => x.id),
            heroes,
            pets: currentAdmission
                ? (existing?.pets ?? []).filter((pet) => currentPetGuids.has(pet.guid))
                : (existing?.pets ?? []),
            petIds: currentAdmission
                ? (existing?.petIds ?? []).filter((id) => currentPetIds.has(id))
                : (existing?.petIds ?? []),
            force: !!r.force,
            story_campaign: story,
            scene_trial_field: story ? sceneTrialField : undefined,
            ...(currentAdmission
                ? { current_group_id: currentAdmission.roster.groupId, current_source: currentAdmission.source }
                : {}),
            heroSlots: currentAdmission
                ? Object.fromEntries(resolvedHeroSlots)
                : Object.fromEntries(requested.map((item) => [item.id, item.pos])),
        }
        if (requestedPets.length)
            attachTrialPets(
                c,
                tables,
                c.state.trialGroup,
                positions,
                currentAdmission ? currentTrialPetSlots(currentAdmission.roster, resolvedHeroSlots) : requestedPets,
            )
        if (currentAdmission && existing) {
            const retained = new Set([
                    ...c.state.trialGroup.heroes.map((hero) => hero.guid),
                    ...c.state.trialGroup.pets.map((pet) => pet.guid),
                ]),
                removed = [...existing.heroes, ...(existing.pets ?? [])].filter((actor) => !retained.has(actor.guid))
            if (removed.length) retireTrialActors(c.state, removed)
        }
        m.groups = m.groups.filter((g) => g.id !== 0)
        m.groups.push({ id: 0, heros: positions, control })
        if (!existing) m.last_group = m.cur_group
        m.cur_group = 0
        m.src = 0
        reconcileMedicineContext(c.state, c.now)
        const fresh =
            !existing && currentAdmission?.source === 'scene' && c.state.storyCampaign?.map_id === c.state.world.map_id
        const newTrialActors = fresh
            ? new Set([...heroes, ...c.state.trialGroup.pets].map((actor) => actor.guid))
            : null
        publish(c, undefined, newTrialActors)
        return {}
    })
}
