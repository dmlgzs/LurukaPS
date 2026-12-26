import { boundedSet, combatState } from './combat-state.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

const validId = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff

// AddShieldData reports individual shields. Other IDs on this actor survive.
export function syncShield(c, uuid, updates) {
    ensure(
        updates.length <= 32 &&
            updates.every(
                (row) => validId(row.id) && Number.isSafeInteger(row.val) && row.val >= 0 && row.val <= 0x7fffffff,
            ),
        'Invalid shield status',
        ErrorCode.InvalidArgument,
    )
    if (!updates.length) return
    const battle = combatState(c.state, c.now)
    const current = new Map((battle.shields?.[uuid] ?? []).map((row) => [row.id, row]))
    const delta = new Map()
    for (const { id, val } of updates) {
        const row = { id, val }
        delta.set(id, row)
        current.delete(id)
        if (val > 0) current.set(id, row)
    }
    // LOCAL bounded cache. Expired shields can lack a removal report.
    while (current.size > 32) current.delete(current.keys().next().value)
    battle.shields ??= {}
    if (current.size) boundedSet(battle.shields, uuid, [...current.values()], 512)
    else delete battle.shields[uuid]
    c.push('CSProtoShieldInfoNtf', { uuid, shield: [...delta.values()] })
}

export function removeShields(c, uuid, ids) {
    ensure(ids.length <= 32 && ids.every(validId), 'Invalid shield removal', ErrorCode.InvalidArgument)
    const battle = combatState(c.state, c.now)
    const saved = battle.shields?.[uuid]
    if (!saved || !ids.length) return
    const remove = new Set(ids)
    const retained = saved.filter((row) => !remove.has(row.id))
    if (retained.length) battle.shields[uuid] = retained
    else delete battle.shields[uuid]
}

// Only accepted, sequenced damage enters here. 10706 already carries the
// delta. Do not send a second damage update or subtract it from HP.
export function applyShieldDamage(battle, hurt, draft) {
    const id = hurt.tar_id
    const current = battle.shields?.[id]
    if (!current?.length) return draft
    let next
    for (const change of hurt.shield_chg) {
        if (!(change.val < 0)) continue
        const index = (next ?? current).findIndex((row) => row.id === change.id)
        if (index < 0) continue
        next ??= current.slice()
        const val = next[index].val + change.val
        if (val > 0) next[index] = { id: change.id, val }
        else next.splice(index, 1)
    }
    if (!next) return draft
    // 10705 borrows the previous combat snapshot until the first change.
    if (draft !== battle.shields) draft = battle.shields = { ...battle.shields }
    if (next.length) draft[id] = next
    else delete draft[id]
    return draft
}
