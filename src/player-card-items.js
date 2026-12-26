import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

export const PLAYER_CARD_SLOT_TYPES = Object.freeze({
    backboard: 202,
    baseboard: 201,
    pet_accessory: 204,
    role: 203,
    profile: 101,
    profile_frame: 102,
})

function countedFrame(row) {
    return row?.type === PLAYER_CARD_SLOT_TYPES.profile_frame && row.countAvailable === 1
}
// A legacy bag row proves one acquisition. Never infer earlier rotations
// from the current season or accept a count from a profile edit.
export function projectFrameCount(tables, stand, items) {
    const owned =
        countedFrame(tables.find('playercard_dress', stand.profile_frame)) &&
        items?.find((item) => item.config === stand.profile_frame)
    if (owned) stand.profile_frame_num = owned.num || 1
    else delete stand.profile_frame_num
}
export function ensurePlayerCardStandPlates(tables, state) {
    const basic = state?.player?.basic_info
    ensure(basic && typeof basic === 'object', 'Player basic info is unavailable', ErrorCode.GameConfig)
    const stand = { ...(basic.stand_plates ?? {}) }
    for (const [field, type] of Object.entries(PLAYER_CARD_SLOT_TYPES)) {
        const defaults = tables.get('playercard_dress').filter((row) => row.type === type && row.defaultComponent === 1)
        ensure(defaults.length === 1, 'Player card category requires one table default', ErrorCode.GameConfig)
        if (stand[field] === undefined || stand[field] === null) {
            stand[field] = field === 'role' ? { config: defaults[0].id, url: '' } : defaults[0].id
        } else if (field === 'role' && typeof stand[field] === 'object' && stand[field].url === undefined) {
            stand[field] = { ...stand[field], url: '' }
        }
    }
    projectFrameCount(tables, stand, state.playerCardItems)
    basic.stand_plates = stand
    return stand
}

export function playerCardSnapshot(tables, state) {
    state.playerCardItems ??= []
    const slots = new Map(state.playerCardItems.map((item, index) => [item.config, index]))
    for (const row of tables.get('playercard_dress'))
        if (row.defaultComponent === 1 && !slots.has(row.id)) {
            slots.set(row.id, state.playerCardItems.length)
            state.playerCardItems.push({ config: row.id, url: '' })
        } else if (countedFrame(row) && slots.has(row.id)) {
            const i = slots.get(row.id)
            const item = state.playerCardItems[i]
            if (!item.num) state.playerCardItems[i] = { ...item, num: 1 }
        }
    return { bags: state.playerCardItems }
}
export function grantPlayerCardItem(tables, state, id) {
    const row = tables.find('playercard_dress', id)
    ensure(row, 'Unknown player card decoration', ErrorCode.CardDressConfNone)
    const { bags } = playerCardSnapshot(tables, state)
    const index = bags.findIndex((item) => item.config === id)
    if (countedFrame(row)) {
        const item = bags[index]
        const num = item ? item.num + 1 : 1
        ensure(
            Number.isSafeInteger(num) && num > 0 && num <= 0xffffffff,
            'Invalid player frame count',
            ErrorCode.GameConfig,
        )
        if (item) bags[index] = { ...item, num }
        else bags.push({ config: id, url: '', num })
        const basic = state.player.basic_info
        if (basic.stand_plates?.profile_frame === id)
            basic.stand_plates = { ...basic.stand_plates, profile_frame_num: num }
    } else {
        if (index >= 0) return
        bags.push({ config: id, url: '' })
    }
    state.playerCardRevision = (state.playerCardRevision ?? 0) + 1
}
