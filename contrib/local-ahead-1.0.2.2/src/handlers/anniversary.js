import { ErrorCode } from '../error-codes.js'
import { ensure } from './common.js'
import { i64, u64 } from '../combat-state.js'

// Anniversary requests 9977 StatQuery / 9980 TestInject.
//
// Evidence (client 1.0.2.2): no anniversary table exists in the export
// manifest; the only anniversary server state is the verified client report
// journal (client-reports.js), whose event ids come from the cs.AnnivClientEventId
// enum, not from a stat/dimension table. The query's dimension strings therefore
// have no configured meaning the server could answer, and test injection has no
// statistic store to write into. Both handlers validate the request and then
// refuse instead of returning fabricated statistics or a silent success.
const MAX_EVENTS = 64
const MAX_DIMENSION = 64

function uint(value, label) {
    ensure(Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff, `Invalid ${label}`)
    return value
}

export function registerAnniversary(on, { gmEnabled } = {}) {
    on('AnnivStatQuery', (c, r) => {
        const dimension = r.dimension ?? ''
        ensure(
            typeof dimension === 'string' && dimension.length <= MAX_DIMENSION && !dimension.includes('\0'),
            'Invalid anniversary dimension',
        )
        uint(r.page ?? 0, 'anniversary page')
        uint(r.page_size ?? 0, 'anniversary page size')
        ensure(false, 'Anniversary statistics configuration is not shipped in this client build', ErrorCode.GameConfig)
    })
    on('AnnivTestInject', (c, r) => {
        ensure(gmEnabled === true, 'Anniversary test injection is GM only', ErrorCode.FunctionClosed)
        const events = r.events ?? []
        ensure(Array.isArray(events) && events.length <= MAX_EVENTS, 'Too many anniversary events')
        for (const event of events) {
            ensure(event && typeof event === 'object', 'Invalid anniversary event')
            ensure(Number.isInteger(event.event_id) && event.event_id > 0, 'Invalid anniversary event id')
            u64(event.entity_id)
            i64(event.value ?? 0)
            ensure(
                event.str_value === undefined ||
                    (typeof event.str_value === 'string' && Buffer.byteLength(event.str_value) <= 8192),
                'Anniversary event text is too large',
            )
        }
        uint(r.repeat ?? 0, 'anniversary repeat')
        ensure(
            typeof (r.auto_fill ?? false) === 'boolean' && typeof (r.flush ?? false) === 'boolean',
            'Invalid anniversary flags',
        )
        ensure(false, 'Anniversary statistics store is not available for test injection', ErrorCode.GameConfig)
    })
}
