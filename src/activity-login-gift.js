// Tie-in pages (type 140) promise their rewardShow for logging in while the
// activity runs. They send no claim request and the reward table has no row for
// it, so the server hands it out once per activity.
import { readDraftField } from './dirty-rows.js'
import { activityValid } from './activity-access.js'
import { grantRewards, parseRewards } from './rewards.js'
import { playerCardChanges, playerCardSnapshot } from './player-card-items.js'

const TIE_IN = 140
const catalogues = new WeakMap()
function gifts(tables) {
    let rows = catalogues.get(tables)
    if (!rows) {
        rows = tables.get('game_events').filter((row) => row.type === TIE_IN && row.rewardShow)
        catalogues.set(tables, rows)
    }
    return rows
}
const received = (state) => readDraftField(state, 'activityLoginGifts') ?? []
const owed = (tables, state, now) =>
    gifts(tables).filter((row) => !received(state).includes(row.id) && activityValid(tables, row, state, now))
export const loginGiftsDue = (tables, state, now) => gifts(tables).length > 0 && owed(tables, state, now).length > 0

// Titles are read on demand. Only the card decorations need a push.
export function grantLoginGifts({ tables, state, now, push }) {
    const { bags } = playerCardSnapshot(tables, state)
    for (const row of owed(tables, state, now)) {
        const owned = new Set(playerCardSnapshot(tables, state).bags.map((item) => item.config)),
            rewards = parseRewards(row.rewardShow).filter((item) => item.itemtype !== 26 || !owned.has(item.itemid))
        if (grantRewards(tables, state, rewards).some((item) => [3, 10].includes(item.itemtype)))
            push('CSProtoSyncPlayerData', { sbag_infos: state.player.sbag_infos, attr_infos: state.player.attr_infos })
        state.activityLoginGifts = [...received(state), row.id]
    }
    const changes = playerCardChanges(tables, state, bags)
    if (changes.bags.length) push('CSProtoStandPlatesBagInfo', changes)
}
