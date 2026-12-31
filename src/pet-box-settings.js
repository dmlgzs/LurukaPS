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

// 6559 changes only presentation. Physical slots use box_id * 100 + slot
// and must remain stable across reordering and logins from older clients.
export function setPetBoxOrder(c, { box_ids: ids }) {
    const count = petBoxCount(c.tables)
    ensure(Array.isArray(ids) && ids.length === count, 'Expected the complete pet box order', ErrorCode.PetBoxNumLimimt)
    const positions = new Map()
    for (const id of ids) {
        ensure(Number.isInteger(id) && id >= 1 && id <= count, 'Pet box does not exist', ErrorCode.PetBoxNotExist)
        ensure(!positions.has(id), 'Duplicate pet box in display order', ErrorCode.PetBoxIdIsExist)
        positions.set(id, positions.size + 1)
    }

    // Display order never renumbers a box. Keep untouched default positions sparse.
    let changed = false
    const next = c.state.petBoxes.map((box) => {
        const pos = positions.get(box.id)
        ensure(pos !== undefined, 'Invalid saved pet box ID', ErrorCode.GameConfig)
        positions.delete(box.id)
        if ((box.display_pos || box.id) === pos) return box
        changed = true
        return { ...box, display_pos: pos }
    })
    for (const [id, display_pos] of positions) {
        if (id === display_pos) continue
        next.push({ id, box_name: '', display_pos })
        changed = true
    }
    // 1.1 applies the submitted permutation in its success callback.
    if (changed) c.state.petBoxes = next
    return {}
}
