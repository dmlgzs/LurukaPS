import { readDraftBranch, readDraftField } from './dirty-rows.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import policy from '../configs/friendly-pet-life-policy.json' with { type: 'json' }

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
// Login and the first accepted hit must use the same pre-ledger HP.
export function initialPetHp(legacy, maxHp) {
    return Number.isSafeInteger(legacy?.hp) && legacy.hp >= 0 ? Math.min(legacy.hp, maxHp) : maxHp
}
export function friendlyPetBattleInfo(state, id, reason = 0) {
    const row = friendlyPetLife(state, id)
    return row ? { uuid: id, hp: row.hp, sp: friendlyPetSp(state, id), alive_state: row.alive_state, reason } : null
}
export function friendlyPetSp(state, id) {
    const battle = readDraftBranch(state, 'combat')
    if (!battle || battle.map_id !== state.world?.map_id) return 0
    // The first accepted SP may still be on the entity. An explicit zero
    // in petSp is a later spend and must take precedence.
    return readDraftField(battle, 'petSp')?.[id] ?? readDraftField(battle, 'entities')?.[id]?.sp ?? 0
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
export function rebaseFriendlyPetMax(state, id, maxHp, materialLevelUp = false) {
    const row = friendlyPetLife(state, id)
    if (!row || row.max_hp === maxHp) return
    ensure(uint(maxHp) && maxHp > 0, 'Friendly pet maximum HP is invalid', ErrorCode.GameConfig)
    let hp = Math.min(row.hp, maxHp)
    if (row.alive_state === 1) hp = Math.floor(maxHp * (1 - row.remaining / row.duration))
    else if (materialLevelUp && policy.enabled && policy.materialLevelUp === 'preserve-ratio-round-half-up-min-one') {
        // 6509 only. Two uint32 HP values can exceed exact Number precision
        // when multiplied, so round the fraction once with integer arithmetic.
        const denominator = BigInt(row.max_hp)
        hp = Math.max(1, Number((BigInt(row.hp) * BigInt(maxHp) + denominator / 2n) / denominator))
    }
    saveFriendlyPetLife(state, id, { ...row, hp, max_hp: maxHp })
}
