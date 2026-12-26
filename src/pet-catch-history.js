import { captureSpawnScope, sameCaptureSpawnScope, currentCaptureResult } from './pet-capture-scope.js'
import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'
import { combatState } from './combat-state.js'

const types = new WeakMap()
function cardTypes(tables) {
    if (!types.has(tables))
        types.set(
            tables,
            tables.get('pet_catchitem').map((r) => r.type),
        )
    return types.get(tables)
}
function row(c, id) {
    const scope = captureSpawnScope(c.state, id),
        ledger = c.state.combat?.catchHistory
    if (!scope || !ledger) return { scope }
    ensure(
        ledger.version === 1 && ledger.targets && typeof ledger.targets === 'object' && !Array.isArray(ledger.targets),
        'Malformed catch history',
        ErrorCode.GameConfig,
    )
    const saved = ledger.targets[id]
    if (!saved || !sameCaptureSpawnScope(saved.scope, scope)) return { scope }
    ensure(
        saved.counts && typeof saved.counts === 'object' && !Array.isArray(saved.counts),
        'Malformed target catch counts',
        ErrorCode.GameConfig,
    )
    return { scope, saved }
}
export function catchAttemptCount(c, id, type) {
    return count(row(c, id).saved, type)
}
function count(saved, type) {
    const n = saved?.counts[type] ?? 0
    ensure(Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff, 'Invalid catch attempt count', ErrorCode.GameConfig)
    return n
}
export function catchAttemptSnapshot(c, id) {
    const saved = row(c, id).saved
    return cardTypes(c.tables).map((type) => ({
        catch_color: type,
        catch_times: count(saved, type),
        player_id: c.id,
    }))
}

// A no-lens scan shows the failures for each color. A final scan can arrive
// during the successful animation. The receipt ledger still counts that hit.
export function scanCatchAttempts(c, id, admitted) {
    const saved = row(c, id).saved
    if (!saved) return admitted ? [] : null
    let exclude
    if (!admitted) {
        const battle = c.state.combat
        const life = battle?.map_id === c.state.world.map_id && battle.entities?.[id]
        if (!life?.captured || !life.catch_finish_pending) return null
        const success = currentCaptureResult(c.state, id)
        if (!success) return null
        const card = c.state.petCatchCards?.[saved.last_key]
        if (
            card?.state !== 'used' ||
            card.target_id !== id ||
            card.result_guid !== success.guid ||
            card.item_id !== success.item_id
        )
            return null
        exclude = c.tables.find('common_item', card.item_id)?.subId
        if (!exclude || !count(saved, exclude)) return null
    }
    const entries = []
    for (const type of cardTypes(c.tables)) {
        const attempts = count(saved, type) - Number(type === exclude)
        if (attempts) entries.push({ catch_color: type, catch_times: attempts, player_id: 0 })
    }
    return entries
}
export function recordCatchAttempt(c, id, type, key) {
    combatState(c.state, c.now)
    const { scope, saved } = row(c, id)
    ensure(scope, 'Catch attempt runtime is unavailable', ErrorCode.GameConfig)
    const count = catchAttemptCount(c, id, type),
        old = c.state.combat.catchHistory
    ensure(count < 0xffffffff, 'Catch attempt counter exhausted', ErrorCode.GameConfig)
    c.state.combat.catchHistory = {
        version: 1,
        targets: { ...old?.targets, [id]: { scope, counts: { ...saved?.counts, [type]: count + 1 }, last_key: key } },
    }
}
export function hasCurrentCatchAttempt(c, id) {
    return !!row(c, id).saved?.last_key
}
