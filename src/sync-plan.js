import { canPlanSync, recordSyncSnapshot, prepareSyncPackets } from './sync-delta.js'

const integers = new Set([
    'bool',
    'int32',
    'uint32',
    'sint32',
    'fixed32',
    'sfixed32',
    'int64',
    'uint64',
    'sint64',
    'fixed64',
    'sfixed64',
])
const conversion = { longs: String, bytes: String, defaults: false, arrays: true, objects: true }
function exactSnapshot(type, seen = new Set()) {
    if (seen.has(type)) return true
    seen.add(type)
    return type.fieldsArray.every(
        (field) =>
            !field.map &&
            (field.resolvedType?.fieldsArray
                ? exactSnapshot(field.resolvedType, seen)
                : integers.has(field.type) || !!field.resolvedType?.values),
    )
}

export class SyncPlan {
    constructor(protocol, session, { deferAll = false } = {}) {
        this.protocol = protocol
        this.session = session
        this.types = new Map()
        this.used = false
        this.deferAll = deferAll
    }
    packet(entry, value, meta = {}) {
        meta ??= {}
        if (
            (!this.deferAll && !canPlanSync(entry.name)) ||
            meta.audience ||
            (meta.recipient && meta.recipient !== this.session.id) ||
            Object.hasOwn(meta, 'id') ||
            Object.hasOwn(meta, 'payload')
        )
            return null
        if (!this.types.has(entry.rsp)) this.types.set(entry.rsp, exactSnapshot(this.protocol.type(entry.rsp)))
        if (!this.types.get(entry.rsp) && (!this.deferAll || canPlanSync(entry.name))) return null
        // Integer-only, non-map messages round-trip exactly without float32
        // quantization, UTF-8 replacement or map-key canonicalization. All
        // existing unknown-field and value checks still run at creation time.
        const protocol = this.protocol,
            snapshot = protocol.encode(entry.rsp, value, (type, message) => type.toObject(message, conversion))
        if (Buffer.isBuffer(snapshot)) return { id: entry.id, payload: snapshot, ...meta }
        let payload
        const packet = {
            id: entry.id,
            get payload() {
                return (payload ??= protocol.encode(entry.rsp, snapshot))
            },
            ...meta,
        }
        if (canPlanSync(entry.name)) recordSyncSnapshot(packet, snapshot)
        this.used = true
        return packet
    }
    finish(packets, name, taskId) {
        return this.used ? prepareSyncPackets(this.protocol, this.session, packets, name, taskId) : packets
    }
}
