import { petView, editPet, editPets, heroView, editHeroes } from '../roster-draft.js'
import { formationHeroHp, livingFormationMember } from '../formation-vitals.js'
import { reconcileMedicineContext } from '../medicine-state.js'
import { settleCombatEnergy } from '../combat-energy.js'
import { registerHeroEquipment } from './hero-equipment.js'
import { isPreviousTrialActor } from './trial-groups.js'
import { temporaryHeroes } from '../trial-actors.js'
import { findActor } from '../roster-index.js'
import { repeatFormationIsLocked } from '../repeat-formation.js'
import { ensurePetNotInKiboTour } from '../kibo-tour-ledger.js'
import { syncBattle } from '../battle.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { effectiveFormationManager, reconcileControlReady } from '../formation-scope.js'
import { mountSelection, repairMountSelection, requireWheelPet, requireWheelSlotEditable } from '../mounts.js'
import { ensure, hero, manager, group, syncPlayer, syncGroupControl } from './common.js'
import { ErrorCode } from '../error-codes.js'
import { moveHeroSoul } from '../hero-wear.js'
import { playerIsInBattle, requirePlayerOutOfBattle } from '../player-battle-state.js'
import { mainHeroForms, mainHeroFormSystemOpen } from '../main-hero.js'
import formPolicy from '../../configs/main-hero-form-policy.json' with { type: 'json' }
import { selectedSouls } from '../soul-materials.js'
import { isHomeMap } from '../home-formation.js'
import { petModelEligibility, requirePetModel, requireNormalFormationPetModels } from '../pet-model-eligibility.js'
import { prepareFormationPets } from '../formation-pet-transfer.js'
import { setPetBoxOrder, setPetBoxSetting } from '../pet-box-settings.js'
import { validateLabelBytes } from '../player-text.js'

function ownedPet(state, guid) {
    const row = editPet(state, String(guid))
    ensure(row, 'Pet not owned', ErrorCode.PetNotExist)
    return row
}

function livingControl(c, ids, preferred, code) {
    return livingFormationMember(c, ids, preferred, code).hero.guid
}

// Resolve the complete request before transferring a worker. Both sides
// then read the same final assignment even when two heroes swap pets.
function planPets(c, infos) {
    const byHero = new Map(),
        byPet = new Map()
    for (const { hero_guid: h = '0', pet_guid: p = '0' } of infos) {
        if (h === '0') {
            ensure(p === '0', 'Pet assigned to empty slot', ErrorCode.InvalidArgument)
            continue
        }
        ensure(!byHero.has(h), 'Duplicate heroes', ErrorCode.SetGroupSendSameHero)
        ensure(findActor(heroView(c.state), h), 'Hero not owned', ErrorCode.HeroNotExist)
        byHero.set(h, p)
        if (p !== '0') {
            ensure(!byPet.has(p), 'Duplicate pets', ErrorCode.InvalidArgument)
            requirePetModel(c.tables, findActor(petView(c.state), p))
            byPet.set(p, h)
        }
    }
    ensure(byHero.size, 'Empty formation', ErrorCode.SetGroupNotSendHero)
    return { byHero, byPet }
}

function checkReserve(c, manager, { byHero, byPet }) {
    for (const id of byPet.keys()) ensurePetNotInKiboTour(c.state, id)
    if (!repeatFormationIsLocked(c.tables, c.state)) return
    for (const { hero_id, pet_id } of group(c.state, manager.type).heros) {
        if (!hero_id || hero_id === '0') continue
        ensure(
            (!byHero.has(hero_id) || byHero.get(hero_id) === pet_id) &&
                (!byPet.has(pet_id) || byPet.get(pet_id) === hero_id),
            'Cannot reassign a repeat dungeon participant',
            ErrorCode.InDungeon,
        )
    }
}

function assignPets(c, { byHero, byPet }) {
    prepareFormationPets(
        c,
        Array.from(byPet.keys(), (id) => ownedPet(c.state, id)),
    )
    const owners = new Set(),
        reassignedPets = new Set()
    editHeroes(
        c.state,
        (h) => byHero.has(h.guid) || byPet.has(h.pet_id),
        (h) => {
            owners.add(h.guid)
            h.pet_id = byHero.get(h.guid) ?? '0'
        },
    )
    editPets(
        c.state,
        (p) => byPet.has(p.guid) || byHero.has(p.hero_id),
        (p) => {
            p.hero_id = byPet.get(p.guid) ?? '0'
            // A missing model must block equipping, but republishing it in
            // 6517/10006 would also roll back removal from a legacy formation.
            if (p.hero_id === '0') {
                const { reason } = petModelEligibility(c.tables, p.config_id)
                if (reason === 'missing-unit' || reason === 'missing-primary-model') {
                    console.warn(
                        '[pet-model]',
                        JSON.stringify({ event: 'unavailable-pet-detach-planned', config: p.config_id, reason }),
                    )
                    return
                }
            }
            reassignedPets.add(p.guid)
        },
    )
    c.heroGrowth = { owners, attributesChanged: true, reassignedPets }
}
export function registerCollection(on) {
    const checkNormalPets = (c, formation, type) => {
        if (manager(c.state, type).type === 1 && formation.id !== 0)
            requireNormalFormationPetModels(c.tables, c.state, formation)
    }
    const syncFormation = (c, data) => {
        // HomePlayerUnitAdapter creates the default hero independently. Save
        // exploration teams with metadata-only src=1, not an avatar reload.
        if (isHomeMap(c.tables, c.state) && data.group_mgrs)
            data = { ...data, group_mgrs: data.group_mgrs.map((m) => ({ ...m, src: 1 })) }
        syncPlayer(c, data)
    }
    const syncGroups = (c) => {
        syncFormation(c, { group_mgrs: c.state.player.group_mgrs })
        syncBattle(c)
    }
    registerHeroEquipment(on)
    on('SetPetBoxInfo', (c, r) => {
        const item = ownedPet(c.state, r.guid)
        const value = (title) => Number(c.tables.get('game').find((row) => row.title === title)?.value)
        const maxBox = value('PET_BOX_NUM'),
            slots = value('PET_BOX_LIMIT')
        ensure(
            Number.isInteger(maxBox) && maxBox > 0 && Number.isInteger(slots) && slots > 0 && slots < 100,
            'Invalid pet box limits',
            ErrorCode.GameConfig,
        )
        const box = Math.floor(r.box_id / 100),
            slot = r.box_id % 100
        ensure(
            Number.isInteger(r.box_id) && box >= 1 && box <= maxBox && slot >= 1 && slot <= slots,
            'Invalid pet box position',
            ErrorCode.PetBoxNumLimimt,
        )
        ensure(
            !petView(c.state).some((other) => other.guid !== item.guid && other.box_id === r.box_id),
            'Pet box position occupied',
            ErrorCode.PetBoxIdIsExist,
        )
        // The page can move to an empty box with no saved custom name yet.
        const addedBox = c.state.petBoxes.some((entry) => entry.id === box) ? null : { id: box, box_name: '' }
        if (item.box_id === r.box_id && !addedBox) return {}
        item.box_id = r.box_id
        if (addedBox) c.state.petBoxes.push(addedBox)
        c.petBoxMove = { guids: new Set([item.guid]), addedBox }
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
        return {}
    })
    on('QuickChangeGroupInfo', (c, r) => {
        const m = manager(c.state, r.type),
            g = group(c.state, r.type, r.id),
            infos = r.infos ?? []
        const slots = Number(c.tables.get('game').find((row) => row.title === 'FORMATION_NUMBER')?.value)
        ensure(Number.isSafeInteger(slots) && slots > 0, 'Invalid formation size configuration', ErrorCode.GameConfig)
        ensure(infos.length <= slots, 'Too many formation slots', ErrorCode.SetGroupSendHeroNumFail)
        const plan = planPets(c, infos)
        const normal = m.type === 1 && g.id !== 0
        const reserve = normal && g.id !== m.cur_group
        // Inactive formations save slots. Only the enable button confirms withdrawal.
        if (reserve) checkReserve(c, m, plan)
        else {
            if (normal) g.control = livingControl(c, plan.byHero.keys(), g.control, ErrorCode.CurGroupAllDead)
            assignPets(c, plan)
        }
        g.heros = infos.map((info) => ({ hero_id: info.hero_guid || '0', pet_id: info.pet_guid || '0' }))
        if (!plan.byHero.has(g.control)) g.control = plan.byHero.keys().next().value
        if (reserve) {
            c.pushBefore('CSProtoSyncPlayerData', {
                group_mgrs: [{ type: m.type, cur_group: m.cur_group, src: 1, groups: [g] }],
            })
            return {}
        }
        reconcileControlReady(c.state)
        reconcileMedicineContext(c.state, c.now)
        if (normal) c.heroGrowth.formation = { ...m, groups: [g] }
        else reconcileFormationPets(c.state)
        return {}
    })
    on('ChangeHeroGroupIndex', (c, r) => {
        const old = group(c.state, r.type, r.group?.id)
        ensure(r.group && r.group.heros.length > 0 && r.group.heros.length <= 3, 'Invalid group size')
        const ids = r.group.heros.filter((x) => x.hero_id && x.hero_id !== '0').map((x) => x.hero_id)
        ensure(ids.length > 0 && new Set(ids).size === ids.length, 'Empty or duplicate heroes')
        ids.forEach((id) => hero(c.state, id))
        checkNormalPets(c, { ...old, heros: r.group.heros }, r.type)
        old.heros = r.group.heros
        reconcileMedicineContext(c.state, c.now)
        old.control = ids.includes(r.group.control) ? r.group.control : ids[0]
        reconcileControlReady(c.state)
        reconcileFormationPets(c.state)
        syncGroups(c)
        return {}
    })
    on('SwitchWorldGroup', (c, r) => {
        const m = manager(c.state, r.type),
            target = group(c.state, r.type, r.group_id),
            normal = m.type === 1 && target.id !== 0
        checkNormalPets(c, target, r.type)
        if (normal) {
            // Explicit zero means no partner. Old slots without a pet field inherit the worn partner.
            const heroes = heroView(c.state)
            const infos = (target.heros ?? []).map((slot) => ({
                hero_guid: slot.hero_id ?? '0',
                pet_guid: slot.pet_id ?? findActor(heroes, slot.hero_id)?.pet_id ?? '0',
            }))
            const plan = planPets(c, infos)
            target.control = livingControl(c, plan.byHero.keys(), target.control, ErrorCode.GroupAllDead)
            assignPets(c, plan)
            for (const slot of target.heros) slot.pet_id = plan.byHero.get(slot.hero_id) ?? '0'
        }
        settleCombatEnergy(c)
        m.last_group = m.cur_group
        m.cur_group = r.group_id
        reconcileControlReady(c.state)
        if (normal) c.heroGrowth.formation = { ...m, groups: [target] }
        reconcileMedicineContext(c.state, c.now)
        if (!normal) syncGroups(c)
        return {}
    })
    on('SwitchMainHeroForm', (c, r) => {
        // heroTotalProperty 0601bdc0 checks system 45, battle and dungeon.
        ensure(
            mainHeroFormSystemOpen(c.tables, c.state),
            'Protagonist form switching is locked',
            ErrorCode.FunctionClosed,
        )
        ensure(
            c.tables.find('world_city', c.state.world.map_id)?.type !== 2,
            'Cannot switch protagonist form in a dungeon',
            ErrorCode.FormSwitchInDungeon,
        )
        ensure(!playerIsInBattle(c.state), 'Cannot switch protagonist form in battle', ErrorCode.FormSwitchInFight)
        const { owned, active } = mainHeroForms(c.tables, c.state),
            target = owned.find((row) => row.guid === r.u64)
        ensure(active && target, 'Protagonist form is not owned', ErrorCode.FormNotExist)
        ensure(target !== active, 'Protagonist form is already active', ErrorCode.FormAlreadyActive)
        settleCombatEnergy(c)
        const from = active.guid,
            to = target.guid,
            shared = { ...active }
        editHeroes(
            c.state,
            (h) => h.guid === from || h.guid === to,
            (h) => {
                h.type = h.guid === to ? 1 : 0
                if (h.guid === to) for (const key of formPolicy.sharedOnSwitch) h[key] = shared[key]
            },
        )
        // A team holds one protagonist. Its partner follows the slot.
        for (const m of c.state.player.group_mgrs)
            for (const g of m.groups ?? []) {
                const slot = g.heros?.find((h) => h.hero_id === from)
                if (!slot) continue
                for (const other of g.heros)
                    if (other.hero_id === to) Object.assign(other, { hero_id: '0', pet_id: '0' })
                slot.hero_id = to
                if (g.control === from) g.control = to
            }
        const m = manager(c.state, 1),
            g = group(c.state, 1),
            heroes = heroView(c.state)
        const plan = planPets(
            c,
            g.heros.map((slot) => ({
                hero_guid: slot.hero_id || '0',
                // Older slots without a pet field inherit the worn partner.
                pet_guid:
                    slot.hero_id && slot.hero_id !== '0'
                        ? (slot.pet_id ?? findActor(heroes, slot.hero_id === to ? from : slot.hero_id)?.pet_id ?? '0')
                        : '0',
            })),
        )
        g.control = livingControl(c, plan.byHero.keys(), g.control, ErrorCode.CurGroupAllDead)
        assignPets(c, plan)
        for (const slot of g.heros) slot.pet_id = plan.byHero.get(slot.hero_id) ?? '0'
        for (const id of [from, to]) c.heroGrowth.owners.add(id)
        reconcileControlReady(c.state)
        reconcileMedicineContext(c.state, c.now)
        c.mainHeroFormChanged = true
        return {}
    })
    on('SwitchWorldGroupControl', (c, r) => {
        const type = r.type ?? effectiveFormationManager(c.state, true)?.type
        const g = group(c.state, type)
        ensure(r.control && r.control !== '0', 'Empty formation control', ErrorCode.HeroNotInGroup)
        const inGroup = g.heros.some((h) => h.hero_id === r.control)
        if (!inGroup && isPreviousTrialActor(c.state, r.control)) {
            manager(c.state, type).src = 0
            c.push('CSProtoSyncPlayerData', { group_mgrs: c.state.player.group_mgrs })
            return {}
        }
        ensure(inGroup, 'Control not in group', ErrorCode.HeroNotInGroup)
        const target =
            findActor(heroView(c.state), r.control) ??
            temporaryHeroes(c.state).find((h) => h.guid === r.control) ??
            (type === 8 ? c.state.cultTrialPreparation?.heroes.find((h) => h.guid === r.control) : undefined)
        ensure(formationHeroHp(c, target) > 0, 'Formation control is down', ErrorCode.GroupHeroDead)
        checkNormalPets(c, g, type)
        settleCombatEnergy(c)
        g.control = r.control
        reconcileControlReady(c.state)
        syncGroupControl(c, type)
        return {}
    })
    on('ChangeGroupName', (c, r) => {
        const changed = group(c.state, r.type, r.group_id)
        changed.group_name = validateLabelBytes(c.tables, r.name)
        // This changes metadata, not the active formation or its attributes.
        syncPlayer(c, { group_mgrs: [{ type: r.type, src: 1, groups: [changed] }] })
        return {}
    })
    on('WearPet', (c, r) => {
        assignPets(c, planPets(c, [r]))
        reconcileFormationPets(c.state)
        return {}
    })
    on('MoveSoulEssence', (c, r) => {
        requirePlayerOutOfBattle(c, 1002)
        const h = hero(c.state, r.hero_id)
        const owners = new Set([h.guid])
        moveHeroSoul(c, h, r.guid, owners)
        c.heroGrowth = { owners, attributesChanged: true }
        return {}
    })
    on('SetLockSoulEssence', (c, r) => {
        const ids = new Set(r.guids?.length ? r.guids : [r.guid])
        const selected = selectedSouls(c.state, ids)
        ensure(selected.size === ids.size, 'Soul essence not owned', ErrorCode.SoulEssenceNotExist)
        for (const item of selected.values()) item.lock = !!r.lock
        return {}
    })
    on('PetChangeName', (c, r) => {
        const target = ownedPet(c.state, r.guid)
        const config = c.tables.find('pet', target.config_id)
        ensure(config, 'Pet configuration unavailable', ErrorCode.PetConfNotExist)
        ensure([0, 1].includes(config.isRename), 'Invalid pet rename configuration', ErrorCode.GameConfig)
        ensure(config.isRename === 1, 'This pet cannot be renamed', ErrorCode.InvalidLogic)
        target.pet_name = validateLabelBytes(c.tables, r.pet_name, { petNickname: true })
        c.pushBefore('CSProtoPetInfoSync', { pet_infos: { pets: [target] } })
        return {}
    })
    on('PetEggLock', (c, r) => {
        const egg = (c.state.petEggs || []).find((e) => String(e.guid) === r.guid)
        ensure(egg, 'Pet egg not owned')
        egg.lock_state = !!r.lock_operate
        c.state.eggRevision = (c.state.eggRevision || 0) + 1
        return {}
    })
    on('PetLock', (c, r) => {
        const target = ownedPet(c.state, r.guid)
        target.is_lock = !!r.lock_operate
        c.pushBefore('CSProtoPetInfoSync', { pet_infos: { pets: [target] } })
        return {}
    })
    function wheelOccupant(c, pos) {
        requirePlayerOutOfBattle(c, 1018)
        ensure(Number.isInteger(pos) && pos >= 1 && pos <= 8, 'Invalid roulette position', ErrorCode.PetRoulettePosFail)
        const entries = petView(c.state).filter((p) => p.roulette_pos === pos)
        ensure(entries.length <= 1, 'Ambiguous mount wheel slot', ErrorCode.PetRoulettePosLimit)
        return entries[0]
    }
    function publishWheel(c, rows, transfer = false) {
        // A work transfer already publishes 6517 through petRevision.
        if (!transfer) c.pushBefore('CSProtoPetInfoSync', { pet_infos: { pets: rows } })
        if (repairMountSelection(c.tables, c.state)) c.pushBefore('CSProtoRideMountInfo', mountSelection(c.state))
    }
    on('PetSetRoulettePos', (c, r) => {
        const old = wheelOccupant(c, r.pos)
        const p = ownedPet(c.state, r.guid)
        requireWheelPet(c.tables, c.state, p)
        if (old?.guid !== p.guid) {
            requireWheelSlotEditable(c.state, old)
            if (p.roulette_pos) requireWheelSlotEditable(c.state, p)
        }
        // The confirmed edit is followed by 6552 only after the callback.
        // Independent ranch producers have no hub slot for 6552 to remove.
        const transfer = !!p.work_status
        if (transfer) prepareFormationPets(c, [p], ErrorCode.PetWorkingStatusRoulette)
        const rows = []
        if (old && old.guid !== p.guid) {
            const displaced = ownedPet(c.state, old.guid)
            displaced.roulette_pos = 0
            rows.push(displaced)
        }
        p.roulette_pos = r.pos
        rows.push(p)
        publishWheel(c, rows, transfer)
        return {}
    })
    on('PetRemoveRoulettePos', (c, r) => {
        const old = wheelOccupant(c, r.u32)
        ensure(old, 'Mount wheel slot is empty', ErrorCode.MountNotInRoulette)
        requireWheelSlotEditable(c.state, old)
        const target = ownedPet(c.state, old.guid)
        target.roulette_pos = 0
        publishWheel(c, [target])
        return {}
    })
    on('PetBoxRename', (c, r) => setPetBoxSetting(c, r, true))
    on('SetPetBoxSetting', (c, r) => setPetBoxSetting(c, r))
    on('SetPetBoxOrder', setPetBoxOrder)
    on('ExchangePetBoxId', (c, r) => {
        const a = ownedPet(c.state, r.guid),
            b = ownedPet(c.state, r.target_guid)
        if (a.box_id !== b.box_id) {
            ;[a.box_id, b.box_id] = [b.box_id, a.box_id]
            // onDragExchangeComplete immediately reads the new source box.
            // The common revision sync publishes6517 before the success ACK.
            c.petBoxMove = { guids: new Set([a.guid, b.guid]) }
            c.state.petRevision = (c.state.petRevision ?? 0) + 1
        }
        return {}
    })
}
