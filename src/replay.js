import { createHash } from 'node:crypto'
// Ordinary requests are a few KB at most; the wire format allows megabytes.
const maxHeldPayload = 64 * 1024
const digest = (payload) => createHash('sha256').update(payload).digest('hex')
const after = (a, b) => {
    const d = (a - b) >>> 0
    return d > 0 && d < 0x80000000
}
export class ReplayWindow {
    constructor(maxBytes = 8 * 1024 * 1024, maxEntries = 256) {
        this.maxBytes = maxBytes
        this.maxEntries = maxEntries
        this.bytes = 0
        this.high = null
        this.floor = null
        this.last = null
        this.cache = new Map()
        this.processed = new Set()
        this.entryRetry = null
        this.entryIdentity = null
    }
    invalidate() {
        this.cache.clear()
        this.bytes = 0
        // An unsolicited state update cannot make an accepted entry safe to
        // execute twice. Keep its identity until post-entry traffic arrives.
        if (this.entryRetry) this.entryRetry = { ...this.entryRetry, buffers: null, size: 0 }
    }
    clearEntryRetry() {
        if (!this.entryRetry) return
        this.bytes -= this.entryRetry.size
        this.entryRetry = null
    }
    // Only the latest request and the entry are kept, so holding their bytes is
    // cheaper than hashing every request that is never sent again. An oversized
    // request keeps a digest instead: its bytes must not stay with the socket.
    identity({ id, payload }) {
        return payload.length > maxHeldPayload ? { id, size: payload.length, digest: digest(payload) } : { id, payload }
    }
    same(identity, { id, payload }) {
        if (identity.id !== id) return false
        if (identity.payload) return identity.payload.equals(payload)
        return identity.size === payload.length && identity.digest === digest(payload)
    }
    find(frame) {
        if (!frame.seq) return null
        if (frame.seq === this.entryIdentity?.seq && this.same(this.entryIdentity.key, frame)) {
            if (!this.entryRetry?.buffers) throw Error('Entry retry requires state resynchronization')
            return this.entryRetry.buffers
        }
        this.clearEntryRetry()
        const record = this.cache.get(frame.seq)
        if (record) {
            if (!this.same(record.key, frame)) throw Error('Sequence reused for a different request')
            return record.buffers
        }
        if (this.floor !== null && !after(frame.seq, this.floor)) throw Error('Request is outside replay window')
        if (this.high !== null) {
            if (this.processed.has(frame.seq))
                throw Error('Request is outside replay window; stale retry requires state resynchronization')
            if (!after(frame.seq, this.high) && (this.high - frame.seq) >>> 0 >= this.maxEntries)
                throw Error('Request is outside replay window')
        }
        return null
    }
    save(frame, buffers, { resetSequence = false } = {}) {
        if (resetSequence) {
            this.cache.clear()
            this.processed.clear()
            this.bytes = 0
            // FullClientReconnect resets the sender to zero. The first packet
            // received may have bypassed a lower-numbered pending message;
            // keep that known lower bound instead of sealing at first arrival.
            this.high = this.last = null
            this.floor = 0
            this.entryRetry = null
            this.entryIdentity = null
            if (frame.seq) {
                const size = buffers.reduce((n, b) => n + b.length, 0),
                    fits = size <= this.maxBytes
                this.entryRetry = {
                    seq: frame.seq,
                    key: this.identity(frame),
                    buffers: fits ? buffers : null,
                    size: fits ? size : 0,
                }
                this.entryIdentity = { seq: frame.seq, key: this.entryRetry.key }
                this.bytes = this.entryRetry.size
            }
            return
        }
        if (!frame.seq) return
        this.clearEntryRetry()
        if (this.high === null) {
            this.high = frame.seq
            this.floor ??= frame.seq
        } else if (after(frame.seq, this.high)) {
            this.high = frame.seq
        }
        // Expire only the sequence slots crossed by the moving floor. A large
        // jump drops the whole window without looping over the sequence gap.
        const advance = ((this.high - this.floor) >>> 0) - this.maxEntries
        if (advance > 0) {
            if (advance >= this.maxEntries) this.processed.clear()
            else for (let i = 1; i <= advance; i++) this.processed.delete((this.floor + i) >>> 0)
            this.floor = (this.high - this.maxEntries) >>> 0
        }
        this.last = frame.seq
        if (after(frame.seq, this.floor)) this.processed.add(frame.seq)
        // Only the last response can be resent. Older requests need just the
        // receipt, including when a push invalidates the last response.
        this.cache.clear()
        this.bytes = 0
        const size = buffers.reduce((n, b) => n + b.length, 0)
        if (size <= this.maxBytes && this.maxEntries > 0) {
            this.cache.set(frame.seq, { key: this.identity(frame), buffers })
            this.bytes = size
        }
    }
}
