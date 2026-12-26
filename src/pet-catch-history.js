import { captureSpawnScope, sameCaptureSpawnScope } from './pet-capture-scope.js'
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
export function catchAttemptSnapshot(c, id, sparse = false) {
    const saved = row(c, id).saved
    // 11031 without a lens sends only attempted card colors. The client
    // defaults missing entries to zero and indexes them by color, not player.
    if (sparse) {
        if (!saved) return []
        const entries = []
        for (const type of cardTypes(c.tables)) {
            const attempts = count(saved, type)
            if (attempts) entries.push({ catch_color: type, catch_times: attempts, player_id: 0 })
        }
        return entries
    }
    return cardTypes(c.tables).map((type) => ({
        catch_color: type,
        catch_times: count(saved, type),
        player_id: c.id,
    }))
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
