import { ensure } from './common.js'
const validId = (n) => Number.isInteger(n) && n > 0 && n <= 0xffffffff
export function registerPlayableSaves(on) {
    on('PlayableUploadSaveData', (c, r) => {
        ensure(Number.isInteger(r.key_id) && r.key_id >= 0 && r.key_id <= 0xffffffff, 'Invalid archive request key')
        const rows = r.save_data ?? []
        ensure(rows.length <= 256, 'Too many archive records')
        const saves = (c.state.playableSaves ??= {}),
            seen = new Set()
        for (const row of rows) {
            ensure(validId(row.play_id) && validId(row.sub_id), 'Invalid archive identity')
            const key = `${row.play_id}:${row.sub_id}`
            ensure(!seen.has(key), 'Duplicate archive identity')
            seen.add(key)
            const bytes = Buffer.from(row.save_data ?? '', 'base64')
            ensure(bytes.length <= 65536, 'Archive record too large')
            saves[key] = { play_id: row.play_id, sub_id: row.sub_id, save_data: bytes.toString('base64') }
        }
        ensure(
            Object.keys(saves).length <= 8192 &&
                Object.values(saves).reduce((n, row) => n + Buffer.byteLength(row.save_data, 'base64'), 0) <=
                    2 * 1024 * 1024,
            'Archive storage limit',
        )
        return { key_id: r.key_id }
    })
    on('PlayableGetSaveData', (c, r) => {
        const ids = r.play_ids ?? []
        ensure(ids.length <= 256 && ids.every(validId), 'Invalid archive query')
        const save_data = []
        if (!ids.length) return { save_data }
        // Preserve the first occurrence of each request ID, regardless of save order.
        const groups = new Map()
        for (const id of ids) if (!groups.has(id)) groups.set(id, [])
        for (const row of Object.values(c.state.playableSaves ?? {})) groups.get(row.play_id)?.push(row)
        for (const [id, found] of groups) {
            found.sort((a, b) => a.sub_id - b.sub_id)
            // Current ArchiveServerPersistenceService.OnPlayableGetSaveDataReqReturn
            // 0602aeea accepts a group with subId0/empty bytes. It also releases
            // remaining waiters for absent groups; this retained empty marker
            // is compatible output, not a requirement of the current receiver.
            save_data.push(...(found.length ? found : [{ play_id: id, sub_id: 0, save_data: '' }]))
        }
        return { save_data }
    })
}
