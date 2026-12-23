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
    #invocation
    constructor({ queue = new RequestQueue(), repository, effects, project } = {}) {
        this.#queue = queue
        this.repository = repository
        this.effects = effects
        this.project = project
    }
    run(owner, action, isCurrent, options) {
        const key = requestOwnerKey(owner)
        if (this.#invocation?.owner === key) throw Error('Nested player request is forbidden')
        return this.#queue.run(
            key,
            () => {
                current(isCurrent)
                if (!options?.suspend) return this.#inside(key, 'route', action)
                let live = true,
                    waiting = false
                const yieldRoute = (barrier, continuation) => {
                    if (
                        !live ||
                        waiting ||
                        this.#invocation?.owner !== key ||
                        this.#invocation.phase !== 'route' ||
                        typeof continuation !== 'function'
                    )
                        throw Error('Player route cannot suspend here')
                    waiting = true
                    const resumed = Promise.resolve(barrier).then(() => {
                        waiting = false
                        if (!live) throw Error('Player route already completed')
                        current(isCurrent)
                        return this.#inside(key, 'route', continuation)
                    })
                    void resumed.catch(() => {})
                    return resumed
                }
                try {
                    const result = this.#inside(key, 'route', () => action(yieldRoute))
                    if (pending(result))
                        return Promise.resolve(result).finally(() => {
                            live = false
                        })
                    live = false
                    return result
                } catch (error) {
                    live = false
                    throw error
                }
            },
            options,
        )
    }
    execute(owner, command, context = {}) {
        owner = requestOwnerKey(owner)
        const program = context.program ?? this
        if (!program.repository || typeof command !== 'function' || typeof program.project !== 'function')
            throw Error('Incomplete request kernel')
        const open = () => {
            const opened = program.repository.open(owner, context)
            const execute = (snapshot) =>
                this.#inside(owner, 'command', () =>
                    this.#execute(owner, snapshot, command, { ...context, snapshot }, program),
                )
            return pending(opened) ? Promise.resolve(opened).then(execute) : execute(opened)
        }
        return this.#enterCommand(owner, open, context.isCurrent)
    }
    // A native repository already owns draft isolation, encoding and atomic
    // persistence. Do not create a second row work unit around that fast path.
    transact(owner, repository, messageId, command, options, isCurrent) {
        const key = requestOwnerKey(owner)
        if (typeof repository?.transact !== 'function' || typeof command !== 'function')
            throw Error('Incomplete native request repository')
        return this.#enterCommand(
            key,
            () => this.#inside(key, 'command', () => repository.transact(owner, messageId, command, options)),
            isCurrent,
        )
    }
    #enterCommand(owner, open, isCurrent) {
        if (this.#invocation?.owner === owner) {
            if (this.#invocation.phase !== 'route') throw Error('Nested player command is forbidden')
            current(isCurrent)
            return open()
        }
        return this.run(owner, open, isCurrent)
    }
    #inside(owner, phase, action) {
        const previous = this.#invocation
        this.#invocation = { owner, phase }
        try {
            return action()
        } finally {
            this.#invocation = previous
        }
    }
    #execute(owner, snapshot, command, context, program) {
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
            program.effects?.flush(work, { context })
            // Validate and encode every required packet while changes are
            // private. Projection must not mutate gameplay state.
            const output = synchronous(program.project(work.view(), result, context))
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
