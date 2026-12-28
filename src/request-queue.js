import { ErrorCode } from './error-codes.js'

export function requestOwnerKey(owner) {
    if (
        (typeof owner === 'number' && !Number.isSafeInteger(owner)) ||
        !['string', 'number', 'bigint'].includes(typeof owner) ||
        !/^\d+$/.test(String(owner))
    )
        throw Error('Invalid request owner')
    const value = BigInt(owner)
    if (value <= 0n) throw Error('Invalid request owner')
    return String(value)
}

// One queue per state owner, not one thread/socket. Idle synchronous commands
// stay synchronous. Only genuinely queued commands allocate a promise.
export class RequestQueue {
    #owners = new Map()
    constructor({ maxPending = 1024, schedule = setImmediate } = {}) {
        if (!Number.isSafeInteger(maxPending) || maxPending < 1 || typeof schedule !== 'function')
            throw Error('Invalid request queue settings')
        this.maxPending = maxPending
        this.schedule = schedule
    }
    run(owner, action, { wait = true } = {}) {
        const key = requestOwnerKey(owner)
        if (typeof action !== 'function') throw Error('Missing request action')
        const current = this.#owners.get(key)
        if (current) {
            if (!wait) throw Object.assign(Error('Player request is in progress'), { code: ErrorCode.SysBusy })
            if (current.queue.length >= this.maxPending)
                return Promise.reject(Object.assign(Error('Player request queue is full'), { code: ErrorCode.SysBusy }))
            const ticket = Promise.withResolvers()
            current.queue.push({ action, ...ticket })
            return ticket.promise
        }
        const slot = { queue: [] }
        this.#owners.set(key, slot)
        return this.#execute(key, slot, action)
    }
    #execute(key, slot, action) {
        let result, pending
        try {
            result = action()
            pending = typeof result?.then === 'function'
        } catch (error) {
            this.#release(key, slot)
            throw error
        }
        if (pending)
            return Promise.resolve(result).then(
                (value) => {
                    this.#release(key, slot)
                    return value
                },
                (error) => {
                    this.#release(key, slot)
                    throw error
                },
            )
        this.#release(key, slot)
        return result
    }
    #release(key, slot) {
        if (!slot.queue.length) {
            this.#owners.delete(key)
            return
        }
        // Let the previous promise's consumers enqueue its ordered response
        // before the next command can publish a later state/SENT generation.
        this.schedule(() => {
            const next = slot.queue.shift()
            try {
                next.resolve(this.#execute(key, slot, next.action))
            } catch (error) {
                next.reject(error)
            }
        })
    }
    pending(owner) {
        return this.#owners.get(requestOwnerKey(owner))?.queue.length ?? 0
    }
    get owners() {
        return this.#owners.size
    }
}
