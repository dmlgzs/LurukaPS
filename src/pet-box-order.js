import { editPet, petView } from './roster-draft.js'
import policy from '../configs/pet-box-order-policy.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { lockedPetBoxes, petBoxCount } from './pet-box-locks.js'
import { petGrade } from './pets.js'
import { captureTalentTier } from './capture-talent-progress.js'
import { temporaryPets } from './trial-actors.js'
import { isRetiredPetConfig } from './pet-model-presentation.js'
import { isTemporaryPet } from './pet-guid.js'
import { hiddenTaskPetGuids } from './task-pet-presentation.js'
function limits(tables) {
    const boxes = petBoxCount(tables),
        size = Number(tables.get('game').find((r) => r.title === 'PET_BOX_LIMIT')?.value)
    ensure(
        Number.isInteger(size) && size > 0 && size < 100 && boxes <= Math.floor(0xffffffff / 100),
        'Invalid pet box capacity',
        ErrorCode.GameConfig,
    )
    return { boxes, size }
}
function sortCandidates(tables, state, boxes, size, included, rules) {
    const temporary = new Set(temporaryPets(state).map((p) => p.guid)),
        occupied = new Set()
    const candidates = [],
        reserved = new Set(),
        identities = new Set()
    const hidden = state.taskPetChoices ? new Set(hiddenTaskPetGuids(tables, state)) : null
    for (const [index, pet] of petView(state).entries()) {
        ensure(
            pet.guid != null && !identities.has(pet.guid),
            'Missing or duplicate saved pet GUID',
            ErrorCode.GameConfig,
        )
        identities.add(pet.guid)
        let trial
        try {
            trial = isTemporaryPet(pet) || temporary.has(pet.guid)
        } catch {
            ensure(false, 'Invalid saved pet GUID', ErrorCode.GameConfig)
        }
        if (trial) continue
        const invisible = isRetiredPetConfig(tables, pet.config_id) || hidden?.has(pet.guid)
        // No slot is allocated to a carried actor or a retained unboxed pet.
        if (!pet.box_id && (invisible || (pet.hero_id && pet.hero_id !== '0'))) continue
        const box = Math.floor(pet.box_id / 100),
            slot = pet.box_id % 100
        ensure(
            Number.isInteger(pet.box_id) &&
                box >= 1 &&
                box <= boxes &&
                slot >= 1 &&
                slot <= size &&
                !occupied.has(pet.box_id),
            'Invalid/overlapping saved pet box position',
            ErrorCode.GameConfig,
        )
        occupied.add(pet.box_id)
        if (!included.has(box)) continue
        // Omitted 6517 rows still own their physical slots in the save.
        if (invisible) reserved.add(pet.box_id)
        else candidates.push({ pet, index, values: values(tables, pet, rules) })
    }
    return { candidates, reserved }
}
// pagePetSortFilter sends these IDs in the user's chosen priority order.
// Keep each comparison key in one place and compute it once per candidate.
const keys = new Map([
    [1, (tables, pet) => pet.grade ?? petGrade(tables, pet)],
    [2, (_, pet) => pet.lv],
    [3, (_, pet, config) => Number(String(config.element).split('|')[0])],
    [4, (_, pet, config) => config.petStage],
    [5, captureTalentTier],
])
function values(tables, pet, rules) {
    const config = tables.find('pet', pet.config_id)
    ensure(config, 'Missing pet configuration', ErrorCode.PetConfNotExist)
    return rules.map((rule) => {
        const value = keys.get(rule)(tables, pet, config)
        ensure(Number.isFinite(value) && value >= 0, 'Invalid pet sorting value', ErrorCode.GameConfig)
        return value
    })
}
export function orderPetBoxes(c, r) {
    ensure(
        ['ascending', 'descending'].includes(policy.sequentialDirection) &&
            policy.allScope === 'unlocked-boxes' &&
            policy.tieBreak === 'original-position' &&
            policy.talentOrder === 'displayed-tier',
        'Invalid local pet box ordering policy',
        ErrorCode.GameConfig,
    )
    const { boxes, size } = limits(c.tables),
        all = r.is_all ?? false,
        rules = r.order_id ?? []
    ensure(
        all || (Number.isInteger(r.box) && r.box >= 1 && r.box <= boxes),
        'Pet box does not exist',
        ErrorCode.PetBoxNotExist,
    )
    ensure(
        Array.isArray(rules) &&
            rules.length > 0 &&
            rules.length <= keys.size &&
            rules.every((id) => keys.has(id)) &&
            new Set(rules).size === rules.length,
        'Invalid pet box sorting priorities',
        ErrorCode.InvalidArgument,
    )
    const locked = new Set(lockedPetBoxes(c.tables, c.state))
    ensure(all || !locked.has(r.box), 'Pet box is locked and cannot be sorted', ErrorCode.PetBoxAlreadlyLock)
    const included = new Set(
        Array.from({ length: boxes }, (_, i) => i + 1).filter((box) => !locked.has(box) && (all || box === r.box)),
    )
    const sign = (r.is_seq_order ?? false) === (policy.sequentialDirection === 'ascending') ? 1 : -1
    const { candidates, reserved } = sortCandidates(c.tables, c.state, boxes, size, included, rules)
    const sorted = candidates.sort((a, b) => {
        for (let i = 0; i < rules.length; i++) {
            const cmp = a.values[i] - b.values[i]
            if (cmp) return cmp * sign
        }
        return a.pet.box_id - b.pet.box_id
    })
    const guids = new Set()
    let next = 0
    for (const box of included) {
        for (let slot = 1; slot <= size && next < sorted.length; slot++) {
            const position = box * 100 + slot
            if (reserved.has(position)) continue
            const { pet, index } = sorted[next++]
            if (pet.box_id === position) continue
            editPet(c.state, pet.guid, index).box_id = position
            guids.add(pet.guid)
        }
    }
    ensure(next === sorted.length, 'Pet box capacity exceeded', ErrorCode.GameConfig)
    if (guids.size) {
        c.petBoxMove = { guids }
        c.state.petRevision = (c.state.petRevision ?? 0) + 1
    }
    return {}
}
export function registerPetBoxOrder(on) {
    on('OrderPetBoxInfo', orderPetBoxes)
}
