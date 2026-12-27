// SpecialAttList attributes use 1/10000 units on the battle wire.
export const specialAttributes = new Set([1, 3, 5, 201, 229, 230])
const movement = new WeakMap()
export function movementCostIds(rows) {
    let ids = movement.get(rows)
    if (!ids) {
        ids = Object.freeze(rows.filter((row) => row.attrID?.startsWith('MOUNT_MOVECOST_')).map((row) => row.attrVal))
        movement.set(rows, ids)
    }
    return ids
}
