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
    basic.stand_plates = stand
    return stand
}

export function playerCardSnapshot(tables, state) {
    state.playerCardItems ??= []
    const ids = new Set(state.playerCardItems.map((item) => item.config))
    for (const row of tables.get('playercard_dress'))
        if (row.defaultComponent === 1 && !ids.has(row.id)) {
            state.playerCardItems.push({ config: row.id, url: '' })
            ids.add(row.id)
        }
    return { bags: state.playerCardItems }
}
export function grantPlayerCardItem(tables, state, id) {
    ensure(tables.find('playercard_dress', id), 'Unknown player card decoration', ErrorCode.CardDressConfNone)
    const { bags } = playerCardSnapshot(tables, state)
    if (bags.some((item) => item.config === id)) return
    bags.push({ config: id, url: '' })
    state.playerCardRevision = (state.playerCardRevision ?? 0) + 1
}
