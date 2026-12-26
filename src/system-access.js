import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'
import { SystemUnlocks } from './system-unlocks.js'
import { starterProfileMode } from './starter-profile.js'
import { readDraftField } from './dirty-rows.js'
const readers = new WeakMap()
const valid = (value, message) => ensure(value, message, ErrorCode.GameConfig)
function validateId(tables, id) {
    valid(
        Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff && tables.find('system_unlock', id),
        'System access configuration is unavailable',
    )
}
function preparedReader(tables, state) {
    starterProfileMode(state)
    if (readDraftField(state, 'systemUnlockProgress') === undefined) return undefined
    let reader = readers.get(tables)
    if (!reader) {
        reader = new SystemUnlocks(tables)
        readers.set(tables, reader)
    }
    return reader
}
// undefined means no prepared authority exists yet. It never means open.
// A caller may retain its existing, specific pre-bootstrap condition in that case.
export function preparedSystemAccess(tables, state, id) {
    validateId(tables, id)
    return preparedReader(tables, state)?.isUnlocked(state, id)
}
// Validate the projection once per observation. Never cache a mutable draft's
// access result across requests or expose the internal membership set.
export function preparedSystemFlags(tables, state, ids) {
    if (!ids.length) return new Map()
    for (const id of ids) validateId(tables, id)
    return preparedReader(tables, state)?.accessFlags(state, ids)
}
