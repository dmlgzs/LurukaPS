// Player data as the server writes it. The current layout rejects shortcuts the
// old one stored unseen, such as items without an identity.
let nextGuid = 990_000_000_000n

export function bagItems(items) {
    return items.map((item) => (item && item.guid === undefined ? { guid: String(nextGuid++), ...item } : item))
}

const attributes = { diamond: 1, gold: 2 }
// A currency is shown in the profile and in the attribute list; both must agree.
export function setCurrency(state, key, amount) {
    state.player.basic_info[key] = amount
    const id = attributes[key],
        attrs = state.player.attr_infos?.attrs,
        row = attrs?.find((attr) => attr.attr_id === id)
    if (row) row.attr_val = String(amount)
    return amount
}

// One record per task, however often a fixture asks for it.
export function finishTask(state, id) {
    const records = (state.taskRecords ??= [])
    if (!records.some((record) => record.task_id === id)) records.push({ task_id: id, count: 1 })
}
