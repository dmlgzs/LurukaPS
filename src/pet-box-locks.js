import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export function freePetSlots(boxCount, boxSize, used, locked, count) {
    const slots = []
    for (let box = 1; box <= boxCount && slots.length < count; box++) {
        if (locked.has(box)) continue
        for (let slot = 1; slot <= boxSize && slots.length < count; slot++) {
            const pos = box * 100 + slot
            if (!used.has(pos)) slots.push(pos)
        }
    }
    return slots
}

export function petBoxCount(tables) {
    const count = Number(tables.get('game').find((row) => row.title === 'PET_BOX_NUM')?.value)
    ensure(Number.isInteger(count) && count > 0 && count <= 0xffffffff, 'Invalid pet box count', ErrorCode.GameConfig)
    return count
}

export function lockedPetBoxes(tables, state) {
    const count = petBoxCount(tables),
        ids = state.lockedPetBoxes ?? []
    ensure(
        Array.isArray(ids) &&
            ids.every((id) => Number.isInteger(id) && id >= 1 && id <= count) &&
            new Set(ids).size === ids.length &&
            ids.length < count,
        'Invalid pet box lock state',
        ErrorCode.GameConfig,
    )
    return [...ids].sort((a, b) => a - b)
}

export function changePetBoxLock(c, r) {
    const count = petBoxCount(c.tables),
        ids = lockedPetBoxes(c.tables, c.state),
        // Current CSLockPetBox.get_lockOperate returns uint default 0 when
        // absent. Lua pagePetBox uses that operation to unlock a house.
        operation = r.lock_operate === undefined ? 0 : r.lock_operate
    ensure(
        Number.isInteger(r.box_id) && r.box_id >= 1 && r.box_id <= count,
        'Pet box does not exist',
        ErrorCode.PetBoxNotExist,
    )
    ensure(operation === 0 || operation === 1, 'Invalid pet box lock operation', ErrorCode.PetLockOperate)
    if (operation === 1) {
        ensure(!ids.includes(r.box_id), 'Pet box already locked', ErrorCode.PetBoxAlreadlyLock)
        ensure(ids.length + 1 < count, 'Cannot lock every pet box', ErrorCode.PetBoxNotAllowLockAll)
        ids.push(r.box_id)
    } else if (ids.includes(r.box_id)) ids.splice(ids.indexOf(r.box_id), 1)
    c.state.lockedPetBoxes = ids.sort((a, b) => a - b)
    c.pushBefore('CSProtoPetInfoSync', { lock_box_id: c.state.lockedPetBoxes })
    return {}
}
