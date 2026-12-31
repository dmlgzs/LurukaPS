import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { changePetBoxLock, petBoxCount } from './pet-box-locks.js'
import { validateLabelBytes } from './player-text.js'

// The client resolves the displayed position to a stable box ID before
// sending. An omitted setting is different from an explicit zero.
export function setPetBoxSetting(c, r, renameOnly = false) {
    const id = r.box_id
    ensure(
        Number.isInteger(id) && id >= 1 && id <= petBoxCount(c.tables),
        'Pet box index is unavailable',
        ErrorCode.PetBoxNotExist,
    )
    const boxes = c.state.petBoxes
    ensure(
        Array.isArray(boxes) && boxes.filter((box) => box.id === id).length <= 1,
        'Saved pet box names are malformed',
        ErrorCode.GameConfig,
    )
    const index = boxes.findIndex((box) => box.id === id)
    const old = boxes[index]
    const name = renameOnly || r.box_name !== undefined ? validateLabelBytes(c.tables, r.box_name) : old?.box_name
    const flag = renameOnly ? undefined : r.special_flag
    if (flag !== undefined)
        ensure(Number.isInteger(flag) && flag >= 0 && flag <= 4, 'Unknown PetBoxSpecialFlag', ErrorCode.ParamError)
    if (!renameOnly && r.lock_operate !== undefined) changePetBoxLock(c, r)
    if (old?.box_name === name && (flag === undefined || (old?.special_flag ?? 0) === flag)) return {}
    const changed = { ...old, id, box_name: name ?? '', ...(flag !== undefined && { special_flag: flag }) }
    c.state.petBoxes = index < 0 ? [...boxes, changed] : boxes.with(index, changed)
    c.pushBefore('CSProtoPetBoxInfoSync', { box_infos: [changed] })
    return {}
}
