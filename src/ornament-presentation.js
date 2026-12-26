// 6029 and 6031 share the same AccessoryManager input. The smelt_return
// preview is independent of the costs and actual SmeltOrnament settlement.
const projections = new WeakMap()
const emptyAffix = Object.freeze([Object.freeze({ type: 1, id: 0, val: 0 })])

function catalogue(tables) {
    let index = projections.get(tables)
    if (index) return index
    index = new Map()
    for (const row of tables.get('accessory')) {
        if (Number.isSafeInteger(row.mainAttr) && row.mainAttr > 0 && row.mainAttr <= 0xffffffff) {
            index.set(row.id, { group: row.mainAttr, plain: row.subParameter === 0 && row.elementAttr === 0 })
        }
    }
    for (const row of tables.get('smelt_return')) {
        if (row.type !== 15) continue
        const item = index.get(row.itemId)
        if (!item || typeof row.smeltCoinNumber !== 'string' || !row.smeltCoinNumber) continue
        const [item_type, item_id, item_num, ...rest] = row.smeltCoinNumber.split('#').map(Number)
        if (
            rest.length ||
            ![item_type, item_id, item_num].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff)
        )
            continue
        item.decomposes = Object.freeze([Object.freeze({ item_type, item_id, item_num })])
    }
    projections.set(tables, index)
    return index
}

export function ornamentPresentation(tables, value) {
    if (!value?.ornaments?.length) return value
    const index = catalogue(tables)
    const ornaments = value.ornaments.map((row) => {
        const defaults = index.get(row.id)
        if (!defaults || row.del) return row
        const result = { ...row }
        if (!row.group) result.group = defaults.group
        if (!row.decomposes?.length && defaults.decomposes) result.decomposes = defaults.decomposes
        // Observed zero-valued slot only. Never roll a stat or replace a real affix.
        if (!row.affixes?.length && defaults.plain) result.affixes = emptyAffix
        return result
    })
    return { ...value, ornaments }
}
