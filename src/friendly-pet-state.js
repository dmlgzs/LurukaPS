import { readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
export function friendlyPetLife(state, id) {
    if (state.combat?.map_id !== state.world.map_id) return null
    const row = readDraftField(state.combat, 'friendlyPets')?.[id]
    if (!row) return null
    ensure(
        typeof id === 'string' &&
            /^[1-9]\d{0,19}$/.test(id) &&
            BigInt(id) <= 0xffffffffffffffffn &&
            row.version === 1 &&
            row.uuid === id &&
            uint(row.hp) &&
            uint(row.max_hp) &&
            row.max_hp > 0 &&
            row.hp <= row.max_hp &&
            [0, 1].includes(row.alive_state) &&
            Number.isFinite(row.duration) &&
            row.duration > 0 &&
            Number.isFinite(row.remaining) &&
            row.remaining >= 0 &&
            row.remaining <= row.duration &&
            (row.alive_state === 1 ? row.remaining > 0 : row.remaining === 0),
        'Stored friendly pet life is malformed',
        ErrorCode.GameConfig,
    )
    if (row.alive_state === 1)
        ensure(
            row.clock &&
                Number.isSafeInteger(row.clock.at) &&
                row.clock.at >= 0 &&
                /^[0-9a-f]{64}$/.test(row.clock.session) &&
                typeof row.clock.running === 'boolean' &&
                typeof row.clock.ready === 'boolean',
            'Stored friendly pet recovery clock is malformed',
            ErrorCode.GameConfig,
        )
    return row
}
export function friendlyPetBattleInfo(state, id, reason = 0) {
    const row = friendlyPetLife(state, id)
    return row ? { uuid: id, hp: row.hp, sp: friendlyPetSp(state, id), alive_state: row.alive_state, reason } : null
}
export function friendlyPetSp(state, id) {
    return state.combat.petSp?.[id] ?? state.combat.entities?.[id]?.sp ?? 0
}
// The combat/explicit-revival callers already have isolated combat roots.
// Replace the map and row rather than mutating a shared deferred child.
export function saveFriendlyPetLife(state, id, row) {
    state.combat.friendlyPets = { ...state.combat.friendlyPets, [id]: row }
}
export function restoreFriendlyPetLife(state, id, hp, maxHp) {
    const row = friendlyPetLife(state, id)
    if (!row) return false
    saveFriendlyPetLife(state, id, { ...row, hp, max_hp: maxHp, alive_state: 0, remaining: 0, clock: undefined })
    return true
}
export function rebaseFriendlyPetMax(state, id, maxHp) {
    const row = friendlyPetLife(state, id)
    if (!row || row.max_hp === maxHp) return
    ensure(uint(maxHp) && maxHp > 0, 'Friendly pet maximum HP is invalid', ErrorCode.GameConfig)
    const hp = row.alive_state === 1 ? Math.floor(maxHp * (1 - row.remaining / row.duration)) : Math.min(row.hp, maxHp)
    saveFriendlyPetLife(state, id, { ...row, hp, max_hp: maxHp })
}
