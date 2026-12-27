import { growupStatus } from './growup-definition-index.js'
import { ErrorCode } from './error-codes.js'
import { ensure } from './handlers/common.js'

const uint = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff

// Current training-day UI displays config.charge - curEnableTime. The new
// cur_count field is separate; it is not the remaining training-use counter.
function chargeLedger(entry, create = false) {
    if (create) {
        ensure(entry && typeof entry === 'object', 'Cultivation status owner is missing', ErrorCode.GameConfig)
        entry.growupRuntime ??= {}
        entry.growupRuntime.statusChargeGrants ??= { version: 1, status_ids: [] }
    }
    const ledger = entry?.growupRuntime?.statusChargeGrants
    if (ledger === undefined) return null
    ensure(
        ledger?.version === 1 &&
            Array.isArray(ledger.status_ids) &&
            ledger.status_ids.every((id) => uint(id) && id > 0) &&
            new Set(ledger.status_ids).size === ledger.status_ids.length,
        'Cultivation status grant ledger is damaged',
        ErrorCode.GameConfig,
    )
    return ledger
}

export function grantGrowupStatus(g, source, entry) {
    ensure(uint(source.charge) && uint(source.duration), 'Invalid cultivation status lifetime', ErrorCode.GameConfig)
    ensure(
        !source.charge || !source.duration,
        'Mixed cultivation status lifetime is not supported',
        ErrorCode.GameConfig,
    )
    let status = g.growup_status.find((row) => row.status_id === source.statusID)
    if (!status) {
        // This is a used-count field, not the acquisition day. Official shop
        // grants also initialize it to zero for finite day-based statuses.
        status = { status_id: source.statusID, cur_enable_time: 0 }
        g.growup_status.push(status)
    }
    status.cur_duration_time = source.duration
    status.cur_count = 0
    if (source.charge > 0) {
        // Retain the existing refresh-on-reapplication behavior. This records
        // a new grant; it does not reconstruct uses of old unversioned data.
        status.cur_enable_time = 0
        const ledger = chargeLedger(entry, true)
        if (!ledger.status_ids.includes(source.statusID)) ledger.status_ids.push(source.statusID)
    }
}

function managedCharge(tables, status, systemId, ledger) {
    if (!ledger?.status_ids.includes(status.status_id)) return null
    const source = growupStatus(tables, status.status_id)
    ensure(
        source?.activityid === systemId &&
            uint(source.charge) &&
            source.charge > 0 &&
            source.duration === 0 &&
            status.cur_duration_time === 0 &&
            uint(status.cur_enable_time) &&
            status.cur_enable_time < source.charge,
        'Cultivation status use record is damaged',
        ErrorCode.GameConfig,
    )
    return source
}

export function consumeGrowupTrainingCharges(tables, g, systemId, entry) {
    const ledger = chargeLedger(entry)
    g.growup_status = g.growup_status.filter((status) => {
        const source = managedCharge(tables, status, systemId, ledger)
        if (!source) return true
        status.cur_enable_time++
        if (status.cur_enable_time < source.charge) return true
        ledger.status_ids = ledger.status_ids.filter((id) => id !== status.status_id)
        return false
    })
}

export function retainGrowupStatusAfterDay(tables, status, systemId, entry) {
    // Old cur_enable_time stored the acquisition day, so its charge usage
    // cannot be inferred. Preserve its former expiry rather than refund uses.
    return managedCharge(tables, status, systemId, chargeLedger(entry)) !== null || status.cur_duration_time > 0
}
