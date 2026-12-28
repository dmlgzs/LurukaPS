import { ensure } from './handlers/common.js'
import { ErrorCode } from './error-codes.js'

// One account-wide SQL sequence shared by every new managed WorldBuff sender.
// Historical receipts are deliberately never reclaimed, including closed ones.
export function allocateWorldBuffGuid(
    store,
    id,
    state,
    tables,
    exhaustionMessage = 'Managed WorldBuff identity exhausted',
) {
    const occupied = new Set([
        ...Object.keys(state.personalBuffSources ?? {}),
        ...Object.keys(state.medicine?.issued ?? {}),
        ...Object.keys(state.medicine?.cleanup ?? {}),
        ...Object.keys(state.heroFood?.issued ?? {}),
        ...Object.values(state.medicine?.receipts ?? {}).flatMap((row) =>
            (row.targets ?? []).map((target) => String(target.buffGuid)),
        ),
        // Avoid numeric cross-deletes in the current C# buffId-keyed cache.
        // This does not repair that consumer's GUID/configuration-key mismatch.
        ...tables.get('world_buff').map((row) => String(row.id)),
    ])
    for (;;) {
        let guid
        try {
            guid = store.nextSequence('personal-world-buff:' + id)
        } catch (error) {
            if (error?.message === 'Sequence exhausted') ensure(false, exhaustionMessage, ErrorCode.GameConfig)
            throw error
        }
        if (!occupied.has(String(guid))) return guid
    }
}
