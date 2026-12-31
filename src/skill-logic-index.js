import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// skillsub_logic is keyed by skillId, not id. The table provider owns one
// immutable catalogue. Keep its mutable map private, including across modes.
const indices = new WeakMap()
export function skillLogicIndex(tables, invalidKeys) {
    let index = indices.get(tables)
    if (!index) {
        const rows = new Map()
        let valid = true
        for (const row of tables.get('skillsub_logic')) {
            const id = row?.skillId
            if (!Number.isSafeInteger(id) || id < 1 || id > 0xffffffff || Array.isArray(row) || rows.has(id))
                valid = false
            rows.set(id, row)
        }
        index = Object.freeze({ get: (id) => rows.get(id), valid })
        indices.set(tables, index)
    }
    // Preserve strict DNA validation even if a tolerant reader populated the
    // cache first. Combat readers retain their existing last-row lookup.
    if (invalidKeys) ensure(index.valid, invalidKeys, ErrorCode.GameConfig)
    return index
}
