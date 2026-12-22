import { ErrorCode } from './error-codes.js'
import { RequestQueue, requestOwnerKey } from './request-queue.js'
import { RequestWork } from './request-work.js'

const pending = (value) => typeof value?.then === 'function'
function synchronous(value) {
    if (pending(value)) {
        void Promise.resolve(value).catch(() => {})
        throw Error('Asynchronous request mutation is forbidden')
    }
    return value
}
function current(check) {
    if (check && !check())
        throw Object.assign(Error('Player connection replaced before execution'), { code: ErrorCode.PlayerNotOnline })
}

// A single owner lane covers execution, commit and publication. Transport
// replay/backpressure and cross-account transactions retain their own contracts.
// Repositories own SQL and cache publication; projections own wire ordering.
export class RequestKernel {
    #queue
    constructor({ queue = new RequestQueue(), repository, effects, project } = {}) {
        this.#queue = queue
        this.repository = repository
        this.effects = effects
        this.project = project
    }
    run(owner, action, isCurrent, options) {
        return this.#queue.run(
            owner,
            () => {
                current(isCurrent)
                return action()
            },
            options,
        )
    }
    execute(owner, command, context = {}) {
        owner = requestOwnerKey(owner)
        if (!this.repository || typeof command !== 'function' || typeof this.project !== 'function')
            throw Error('Incomplete request kernel')
        return this.run(
            owner,
            () => {
                const opened = this.repository.open(owner, context)
                return pending(opened)
                    ? Promise.resolve(opened).then((snapshot) => this.#execute(owner, snapshot, command, context))
                    : this.#execute(owner, opened, command, context)
            },
            context.isCurrent,
        )
    }
    #execute(owner, snapshot, command, context) {
        let work,
            prepared,
            committed = false
        const failed = (error) => {
            // A completed SQL commit cannot be undone by a failed cache/outbox
            // publication. Retire that repository generation instead of retrying
            // its business callback or pretending it rolled back.
            if (committed) {
                try {
                    snapshot.invalidate?.(error)
                } catch {}
            }
            work?.abort()
            throw error
        }
        try {
            current(context.isCurrent)
            if (requestOwnerKey(snapshot.owner) !== owner) throw Error('Mismatched request repository owner')
            work = new RequestWork({
                owner,
                revision: snapshot.revision,
                read: snapshot.read,
                validate: snapshot.validate,
            })
            const result = synchronous(command(work, context))
            this.effects?.flush(work, { context })
            // Validate and encode every required packet while changes are
            // private. Projection must not mutate gameplay state.
            const output = synchronous(this.project(work.view(), result, context))
            const changes = work.seal()
            prepared = synchronous(snapshot.prepare(changes, context))
            if (typeof prepared?.commit !== 'function' || typeof prepared.publish !== 'function')
                throw Error('Incomplete request commit plan')
            current(context.isCurrent)
            const publish = (receipt) => {
                committed = true
                synchronous(prepared.publish(receipt))
                return output
            }
            const receipt = prepared.commit()
            if (pending(receipt)) return Promise.resolve(receipt).then(publish).catch(failed)
            return publish(receipt)
        } catch (error) {
            return failed(error)
        }
    }
    pending(owner) {
        return this.#queue.pending(owner)
    }
    get owners() {
        return this.#queue.owners
    }
}
