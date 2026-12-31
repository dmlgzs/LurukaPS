import metadata from '../configs/client-menu-systems.json' with { type: 'json' }
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const positive = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff

export function syncClientMenuAvailability(c) {
    ensure(
        metadata.schemaVersion === 1 &&
            metadata.model === 'native-main-menu-system-references' &&
            Array.isArray(metadata.references) &&
            metadata.references.length > 0 &&
            metadata.references.every((row) => positive(row.systemId)),
        'Client menu reference metadata is malformed',
        ErrorCode.GameConfig,
    )
    const previous = c.state.clientMenuAvailability
    ensure(
        previous === undefined ||
            (previous?.version === 1 &&
                Array.isArray(previous.closed) &&
                previous.closed.every(positive) &&
                new Set(previous.closed).size === previous.closed.length),
        'Saved client menu availability projection is malformed',
        ErrorCode.GameConfig,
    )
    // Only actual menu references are considered. Other enum values can be
    // platform switches rather than table-backed systems and must stay alone.
    const closed = [...new Set(metadata.references.map((row) => row.systemId))]
        .filter((id) => !c.tables.find('system_unlock', id))
        .sort((a, b) => a - b)
    const missing = new Set(closed)
    const release = (previous?.closed ?? []).filter((id) => !missing.has(id))
    const syslist = [
        ...release.map((sysId) => ({ sysId, status: 0, reason: '' })),
        ...closed.map((sysId) => ({ sysId, status: 1, reason: '此菜单功能暂不可用' })),
    ]
    if (!syslist.length) return
    c.pushBefore('CSProtoDGTSystemCloseSync', { syslist })
    // This owns only this projection's platform bans. Normal unlock grants,
    // opaque user locks and any unrelated platform-ban IDs remain unchanged.
    c.state.clientMenuAvailability = { version: 1, closed }
}
