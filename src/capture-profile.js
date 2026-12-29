import { PLAYER_CARD_SLOT_TYPES, ensurePlayerCardStandPlates } from './player-card-items.js'
import { grantPlayerTitle } from './player-titles.js'

// Merge 5104 by decoration ID. A later count replaces the old count, and
// a deletion must retire even a slot that was selected in the entry packet.
export function restoreCapturedCard(tables, state, rows, now, skipped) {
    const latest = new Map()
    for (const row of rows) latest.set(row.config, row)
    const items = [],
        unavailable = new Set()
    for (const { config, url = '', num, deadtime, deleted } of latest.values()) {
        if (deleted || (deadtime && deadtime < now)) {
            unavailable.add(config)
            continue
        }
        if (!tables.find('playercard_dress', config)) {
            skipped.push(`名片装扮 ${config}（当前表中没有）`)
            unavailable.add(config)
            continue
        }
        items.push({ config, url, ...(num && { num }), ...(deadtime && { deadtime }) })
    }
    state.playerCardItems = items
    const stand = state.player.basic_info.stand_plates
    if (!stand) return
    for (const [key, type] of Object.entries(PLAYER_CARD_SLOT_TYPES)) {
        const id = key === 'role' ? stand.role?.config : stand[key]
        if (!id || unavailable.has(id) || tables.find('playercard_dress', id)?.type !== type) {
            delete stand[key]
            if (key === 'profile_frame') delete stand.profile_frame_limittime
        }
    }
    ensurePlayerCardStandPlates(tables, state)
}

// 5001 is proof of the equipped permanent titles even if the player never
// opened 10300. Do not turn a seasonal selection into permanent ownership.
export function restoreCapturedTitles(tables, state, infos, skipped) {
    const basic = state.player.basic_info
    const owned = new Map(infos.map((row) => [row.id, row]))
    const limited = new Set(
        tables
            .get('common_timelimit_item')
            .filter((row) => row.type === 17)
            .map((row) => row.itemId),
    )
    for (const [field, type] of [
        ['preffix_title', 1],
        ['suffix_title', 2],
    ]) {
        const id = basic[field]
        if (!id) continue
        if (tables.find('player_title', id)?.type !== type) {
            skipped.push(`已佩戴称号 ${id}（当前表中缺失或位置不符）`)
            basic[field] = 0
            continue
        }
        if (!owned.has(id)) owned.set(id, { id, type })
    }
    for (const { id, type, deadtime } of owned.values()) {
        const row = tables.find('player_title', id)
        if (!row || (type && type !== row.type) || deadtime || limited.has(id)) {
            skipped.push(`称号 ${id}（限时或无法核对）`)
            // friendState:getPreTitle/getLaterTitle explicitly recognize zero.
            if (basic.preffix_title === id) basic.preffix_title = 0
            if (basic.suffix_title === id) basic.suffix_title = 0
            continue
        }
        grantPlayerTitle(tables, state, id)
    }
}
