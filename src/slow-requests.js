import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import path from 'node:path'

const round = (ms) => Math.round(ms * 10) / 10
const LAG_INTERVAL_MS = 100

// Records only what a player can feel. Lines are appended off the main thread:
// a log about slow disks must not add its own wait to a request.
export class SlowRequests {
    #lines = []
    #writing
    #size
    #dropped = 0
    #announced = false
    #timer
    #busy = 0
    constructor(filename, logger = console, { thresholdMs = 50, maxBytes = 4 * 1024 * 1024, maxQueued = 1000 } = {}) {
        this.filename = filename
        this.logger = logger
        // An unreachable limit keeps the check in the request loop to one comparison.
        this.thresholdMs = filename && thresholdMs > 0 ? thresholdMs : Infinity
        this.maxBytes = maxBytes
        this.maxQueued = maxQueued
    }
    get enabled() {
        return this.thresholdMs !== Infinity
    }
    // waited: main-thread time from arrival to handling, then from handing the
    // request to the writer until its answer. saving: what the writer spent on
    // the saves that finished meanwhile. blocked: saves this thread ran itself.
    request({ name, accountId, received, started, waiting, answered, sent, saves, saving, blocked, replyBytes }) {
        const total = sent - received,
            queued = started - received,
            waited = waiting === undefined ? 0 : answered - waiting,
            ran = (waiting ?? answered) - started,
            mainSave = Math.min(blocked, ran),
            compute = ran - mainSave,
            send = sent - answered,
            // A save may have begun before this request arrived.
            disk = Math.min(saving, queued + waited) + mainSave,
            other = queued + waited + mainSave - disk
        this.#busy += ran + send
        // 'wait' is time spent neither saving nor on this request's first run:
        // other requests came first, or a staged login let them in between.
        const most = Math.max(disk, compute + send, other)
        this.#push({
            event: 'request',
            name,
            account_id: accountId ?? null,
            cause: most === disk ? 'disk' : most === other ? 'wait' : 'compute',
            total_ms: round(total),
            queue_ms: round(queued),
            compute_ms: round(compute),
            wait_ms: round(waited),
            send_ms: round(send),
            disk_ms: round(disk),
            saves,
            reply_bytes: replyBytes,
        })
    }
    save(ms, accounts) {
        if (ms >= this.thresholdMs) this.#push({ event: 'save', disk_ms: round(ms), accounts })
    }
    // A request that arrives while this thread is busy is not visible to it
    // yet. A late timer is, whatever held the thread: a pause, a timer, a page.
    watch(online) {
        if (!this.enabled || this.#timer) return
        let last = performance.now()
        this.#timer = setInterval(() => {
            const now = performance.now(),
                late = now - last - LAG_INTERVAL_MS,
                busy = this.#busy
            last = now
            this.#busy = 0
            if (late - busy >= this.thresholdMs && online()) this.#push({ event: 'blocked', blocked_ms: round(late) })
        }, LAG_INTERVAL_MS)
        this.#timer.unref()
    }
    async close() {
        clearInterval(this.#timer)
        this.#timer = undefined
        await this.#writing
    }
    #push(entry) {
        if (!this.enabled) return
        if (this.#lines.length >= this.maxQueued) {
            this.#dropped++
            return
        }
        this.#lines.push(JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n')
        this.#writing ??= this.#write().finally(() => (this.#writing = undefined))
    }
    async #write() {
        try {
            if (this.#size === undefined) {
                await mkdir(path.dirname(this.filename), { recursive: true })
                this.#size = await stat(this.filename).then(
                    ({ size }) => size,
                    () => 0,
                )
            }
            while (this.#lines.length) {
                if (this.#dropped) {
                    this.#lines.push(JSON.stringify({ time: new Date().toISOString(), dropped: this.#dropped }) + '\n')
                    this.#dropped = 0
                }
                const text = this.#lines.splice(0).join(''),
                    bytes = Buffer.byteLength(text)
                if (this.#size && this.#size + bytes > this.maxBytes) {
                    // Keep one earlier file, so the newest entries always fit.
                    await rename(this.filename, this.filename + '.old')
                    this.#size = 0
                }
                await appendFile(this.filename, text)
                this.#size += bytes
                if (!this.#announced) {
                    this.#announced = true
                    this.logger.info?.(
                        `Slow requests (${this.thresholdMs} ms or more) are recorded in ${this.filename}`,
                    )
                }
            }
        } catch (error) {
            this.thresholdMs = Infinity
            this.#lines.length = 0
            this.logger.warn(`Slow request log disabled: ${error.code ?? error.message}`)
        }
    }
}
