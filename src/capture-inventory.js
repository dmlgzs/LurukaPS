import { CaptureError } from './capture-file.js'

// BagManager.rsp_syncBagInfo applies 5001 and 5008 by stack GUID. An update
// carries the resulting count, not an amount to add. Renumber only after merging.
export function capturedBag(login) {
    const stacks = new Map()
    for (const { name, data } of login) {
        const initial = name === 'CSProtoEnterGame'
        if (!initial && name !== 'CSProtoSyncPlayerData') continue
        for (const row of (initial ? data.data : data)?.sbag_infos?.items ?? []) {
            // Keep unnumbered standalone entries from older full snapshots distinct.
            const key = row.guid && row.guid !== '0' ? row.guid : null
            if (!key && !initial) throw new CaptureError('登录期间的背包变更缺少物品实例编号')
            if (!row.itemnum) {
                if (key) stacks.delete(key)
                continue
            }
            const previous = key && stacks.get(key)
            const itemid = row.itemid || previous?.itemid
            if (!itemid || !Number.isSafeInteger(row.itemnum) || row.itemnum < 1)
                throw new CaptureError('登录期间的背包物品或数量无效')
            stacks.set(key ?? row, { ...row, itemid, itemtype: row.itemtype || 3 })
        }
    }
    return [...stacks.values()]
}
