import { readDraftField } from '../dirty-rows.js'
import { petView, editPet, editPets, heroView, editHeroes } from '../roster-draft.js'
import { reconcileMedicineContext } from '../medicine-state.js'
import { settleCombatEnergy } from '../combat-energy.js'
import { registerHeroEquipment } from './hero-equipment.js'
import { isPreviousTrialActor } from './trial-groups.js'
import { syncBattle } from '../battle.js'
import { reconcileFormationPets } from '../formation-pets.js'
import { mountPayload, repairMountSelection } from '../mounts.js'
import { ensure, textValue, hero, pet, manager, group, syncPlayer, syncPets, syncGroupControl } from './common.js'
import { ErrorCode } from '../error-codes.js'
import { moveHeroSoul } from '../hero-wear.js'
import { requirePlayerOutOfBattle } from '../player-battle-state.js'
import { selectedSouls } from '../soul-materials.js'
import { isHomeMap } from '../home-formation.js'
import { requirePetModel, requireNormalFormationPetModels } from '../pet-model-eligibility.js'
import { prepareFormationPet } from '../formation-pet-transfer.js'
import { petBoxCount } from '../pet-box-locks.js'
import { validatePetNameBytes } from '../player-text.js'

function ownedPet(state, guid) {
    const row = editPet(state, String(guid))
    ensure(row, 'Pet not owned', ErrorCode.PetNotExist)
    return row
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
    const syncEquipment = (c) => {
        // Sending the souls must not copy them into the request.
        const soulessence_infos = readDraftField(c.state.player, 'soulessence_infos')
        syncPlayer(c, { heros_info: c.state.player.heros_info, soulessence_infos })
        syncPets(c)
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
        const addedBox = !c.state.petBoxes.some((entry) => entry.id === box)
        if (item.box_id === r.box_id && !addedBox) return {}
        item.box_id = r.box_id
        if (addedBox) {
            c.state.petBoxes.push({ id: box, box_name: Buffer.from(`奇波小屋${box}`).toString('base64') })
        }
        c.petBoxMove = { guids: [item.guid], addedBox }
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
        return {}
    })
    on('QuickChangeGroupInfo', (c, r) => {
        const g = group(c.state, r.type, r.id),
            infos = r.infos ?? []
        ensure(infos.length >= 1 && infos.length <= 3, 'Invalid quick formation size')
        const heroIds = infos.map((x) => x.hero_guid ?? '0').filter((x) => x !== '0'),
            petIds = infos.map((x) => x.pet_guid ?? '0').filter((x) => x !== '0')
        ensure(heroIds.length > 0 && new Set(heroIds).size === heroIds.length, 'Empty or duplicate heroes')
        ensure(new Set(petIds).size === petIds.length, 'Duplicate pets')
        for (const info of infos) {
            if (info.hero_guid && info.hero_guid !== '0') hero(c.state, info.hero_guid)
            else ensure(!info.pet_guid || info.pet_guid === '0', 'Pet assigned to empty slot')
            if (info.pet_guid && info.pet_guid !== '0') requirePetModel(c.tables, pet(c.state, info.pet_guid))
        }
        for (const id of petIds) prepareFormationPet(c, pet(c.state, id))
        // Clear all selected assignments first so simultaneous pet swaps cannot
        // detach a pet that was already moved earlier in the same batch.
        editHeroes(
            c.state,
            (h) => heroIds.includes(h.guid) || petIds.includes(h.pet_id),
            (h) => (h.pet_id = '0'),
        )
        editPets(
            c.state,
            (p) => heroIds.includes(p.hero_id) || petIds.includes(p.guid),
            (p) => (p.hero_id = '0'),
        )
        for (const info of infos)
            if (info.hero_guid && info.hero_guid !== '0') {
                const h = hero(c.state, info.hero_guid)
                h.pet_id = info.pet_guid || '0'
                if (h.pet_id !== '0') pet(c.state, h.pet_id).hero_id = h.guid
            }
        g.heros = infos.map((info) => ({ hero_id: info.hero_guid || '0', pet_id: info.pet_guid || '0' }))
        reconcileMedicineContext(c.state, c.now)
        reconcileFormationPets(c.state)
        if (!heroIds.includes(g.control)) g.control = heroIds[0]
        const syncContext = { ...c, push: c.pushBefore }
        syncFormation(syncContext, { group_mgrs: c.state.player.group_mgrs, heros_info: c.state.player.heros_info })
        syncPets(syncContext)
        syncBattle(syncContext)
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
            // The current enable-team page confirms leaving home work before
            // 5982. Old saved bindings can still retain that work reference.
            const ids = new Set()
            for (const slot of target.heros ?? []) {
                const owner = heroView(c.state).find((entry) => entry.guid === slot.hero_id)
                for (const id of [slot.pet_id, owner?.pet_id]) if (id && id !== '0') ids.add(id)
            }
            for (const id of ids) prepareFormationPet(c, pet(c.state, id))
        }
        settleCombatEnergy(c)
        m.last_group = m.cur_group
        m.cur_group = r.group_id
        reconcileMedicineContext(c.state, c.now)
        const update = normal ? { ...c, push: c.pushBefore } : c
        // Deliver role changes before publishing the team that activates pets.
        if (normal) syncPets(update)
        syncGroups(update)
        return {}
    })
    on('SwitchWorldGroupControl', (c, r) => {
        const g = group(c.state, r.type)
        if (!g.heros.some((h) => h.hero_id === r.control) && isPreviousTrialActor(c.state, r.control)) {
            manager(c.state, r.type).src = 0
            c.push('CSProtoSyncPlayerData', { group_mgrs: c.state.player.group_mgrs })
            return {}
        }
        ensure(
            g.heros.some((h) => h.hero_id === r.control),
            'Control not in group',
        )
        checkNormalPets(c, g, r.type)
        settleCombatEnergy(c)
        g.control = r.control
        syncGroupControl(c, r.type)
        return {}
    })
    on('ChangeGroupName', (c, r) => {
        const changed = group(c.state, r.type, r.group_id)
        changed.group_name = textValue(r.name, 30)
        // This changes metadata, not the active formation or its attributes.
        syncPlayer(c, { group_mgrs: [{ type: r.type, src: 1, groups: [changed] }] })
        return {}
    })
    on('WearPet', (c, r) => {
        const h = hero(c.state, r.hero_guid)
        const p = r.pet_guid && r.pet_guid !== '0' ? pet(c.state, r.pet_guid) : null
        if (p) requirePetModel(c.tables, p)
        if (p) prepareFormationPet(c, p)
        editPets(
            c.state,
            (x) => x.hero_id === h.guid,
            (x) => (x.hero_id = '0'),
        )
        editHeroes(
            c.state,
            (x) => p && x.pet_id === p.guid,
            (x) => (x.pet_id = '0'),
        )
        h.pet_id = p?.guid || '0'
        if (p) p.hero_id = h.guid
        reconcileFormationPets(c.state)
        const update = { ...c, push: c.pushBefore }
        syncEquipment(update)
        syncFormation(update, { group_mgrs: c.state.player.group_mgrs })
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
        target.pet_name = validatePetNameBytes(c.tables, r.pet_name)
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
    on('PetSetRoulettePos', (c, r) => {
        ensure(
            Number.isInteger(r.pos) && r.pos >= 1 && r.pos <= 8,
            'Invalid roulette position',
            ErrorCode.PetRoulettePosFail,
        )
        const p = pet(c.state, r.guid)
        ensure(c.tables.find('mount', p.config_id), 'Pet has no mount configuration', ErrorCode.PetIsNotMount)
        // The confirmed edit is followed by 6552 only after the callback.
        // Independent ranch producers have no hub slot for 6552 to remove.
        const transfer = !!p.work_status
        if (transfer) prepareFormationPet(c, p, ErrorCode.PetWorkingStatusRoulette)
        editPets(
            c.state,
            (x) => x.roulette_pos === r.pos,
            (x) => (x.roulette_pos = 0),
        )
        p.roulette_pos = r.pos
        // The current edit-page callback queries free slots immediately.
        const update = { ...c, push: c.pushBefore }
        // A transfer already publishes 6517 through petRevision before ACK.
        if (!transfer) syncPets(update)
        if (repairMountSelection(c.tables, c.state))
            update.push('CSProtoRideMountInfo', mountPayload(c.tables, c.state))
        return {}
    })
    on('PetRemoveRoulettePos', (c, r) => {
        ensure(r.u32 >= 1 && r.u32 <= 8, 'Invalid roulette position', ErrorCode.PetRoulettePosFail)
        editPets(
            c.state,
            (x) => x.roulette_pos === r.u32,
            (x) => (x.roulette_pos = 0),
        )
        const update = { ...c, push: c.pushBefore }
        syncPets(update)
        if (repairMountSelection(c.tables, c.state))
            update.push('CSProtoRideMountInfo', mountPayload(c.tables, c.state))
        return {}
    })
    on('PetBoxRename', (c, r) => {
        ensure(r.box_id !== 0, 'Pet box index is zero', ErrorCode.PetBoxIdZero)
        ensure(
            Number.isInteger(r.box_id) && r.box_id >= 1 && r.box_id <= petBoxCount(c.tables),
            'Pet box index is unavailable',
            ErrorCode.PetBoxNotExist,
        )
        const boxes = c.state.petBoxes
        ensure(
            Array.isArray(boxes) && boxes.filter((box) => box.id === r.box_id).length <= 1,
            'Saved pet box names are malformed',
            ErrorCode.GameConfig,
        )
        const name = validatePetNameBytes(c.tables, r.box_name, { box: true })
        // Current getInitPetBox creates every configured index, including
        // empty boxes with no saved custom name. Naming does not grant a pet.
        c.state.petBoxes = boxes.some((box) => box.id === r.box_id)
            ? boxes.map((box) => (box.id === r.box_id ? { ...box, box_name: name } : box))
            : [...boxes, { id: r.box_id, box_name: name }]
        c.pushBefore('CSProtoPetBoxInfoSync', { box_infos: c.state.petBoxes })
        return {}
    })
    on('ExchangePetBoxId', (c, r) => {
        const a = ownedPet(c.state, r.guid),
            b = ownedPet(c.state, r.target_guid)
        if (a.box_id !== b.box_id) {
            ;[a.box_id, b.box_id] = [b.box_id, a.box_id]
            // onDragExchangeComplete immediately reads the new source box.
            // The common revision sync publishes6517 before the success ACK.
            c.petBoxMove = { guids: [a.guid, b.guid] }
            c.state.petRevision = (c.state.petRevision ?? 0) + 1
        }
        return {}
    })
}
