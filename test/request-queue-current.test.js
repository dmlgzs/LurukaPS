import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestQueue, requestOwnerKey } from '../src/request-queue.js'
import { ErrorCode } from '../src/error-codes.js'

test('idle player requests stay synchronous and long numeric identities share their canonical queue', () => {
    const queue = new RequestQueue()
    assert.equal(
        queue.run('12345678901', () => 42),
        42,
    )
    assert.equal(queue.owners, 0)
    assert.equal(requestOwnerKey('012345678901'), requestOwnerKey(12345678901))
    assert.equal(requestOwnerKey(18446744073709551615n), '18446744073709551615')
    assert.throws(() => requestOwnerKey(Number.MAX_SAFE_INTEGER + 1), /Invalid request owner/)
})

test('one player serializes writes while another stays independent and replies precede later publication', async () => {
    const queue = new RequestQueue(),
        gate = Promise.withResolvers(),
        log = []
    const first = queue.run('12345678901', async () => {
        log.push('first-start')
        await gate.promise
        log.push('first-commit')
        return 1
    })
    const second = queue.run(12345678901, () => {
        log.push('second-commit')
        return 2
    })
    assert.equal(
        queue.run('12345678902', () => 3),
        3,
    )
    assert.deepEqual(log, ['first-start'])
    gate.resolve()
    assert.equal(await first, 1)
    log.push('first-reply')
    assert.equal(await second, 2)
    assert.deepEqual(log, ['first-start', 'first-commit', 'first-reply', 'second-commit'])
    assert.equal(queue.owners, 0)
})

test('queued failure is not retried, does not wedge the owner and ownership can be checked before side effects', async () => {
    const queue = new RequestQueue(),
        gate = Promise.withResolvers()
    let valid = true,
        mutations = 0
    const first = queue.run(1, () => gate.promise)
    const stale = queue.run(1, () => {
        if (!valid) throw Error('owner replaced')
        mutations++
        return 1
    })
    const last = queue.run(1, () => 2)
    valid = false
    gate.resolve()
    await first
    await assert.rejects(stale, /owner replaced/)
    assert.equal(await last, 2)
    assert.equal(mutations, 0)
    assert.equal(queue.owners, 0)
    assert.throws(
        () =>
            queue.run(1, () => {
                throw Error('sync fail')
            }),
        /sync fail/,
    )
    assert.equal(
        queue.run(1, () => 4),
        4,
    )
})

test('pending requests are bounded without executing a rejected command', async () => {
    const queue = new RequestQueue({ maxPending: 1 }),
        gate = Promise.withResolvers()
    const first = queue.run(1, () => gate.promise),
        second = queue.run(1, () => 2)
    await assert.rejects(
        queue.run(1, () => {
            throw Error('must not execute')
        }),
        (error) => error.code === ErrorCode.SysBusy,
    )
    gate.resolve()
    await first
    assert.equal(await second, 2)
})

test('a failing thenable accessor releases the owner instead of wedging the queue', () => {
    const queue = new RequestQueue()
    assert.throws(
        () =>
            queue.run(1, () => ({
                get then() {
                    throw Error('bad thenable')
                },
            })),
        /bad thenable/,
    )
    assert.equal(queue.owners, 0)
    assert.equal(
        queue.run(1, () => 5),
        5,
    )
})

test('synchronous audit leases reject a busy owner without enqueueing an escaping callback', async () => {
    const queue = new RequestQueue(),
        gate = Promise.withResolvers()
    let mutations = 0
    const pending = queue.run(1, () => gate.promise)
    assert.throws(
        () => queue.run(1, () => mutations++, { wait: false }),
        (error) => error.code === ErrorCode.SysBusy,
    )
    assert.equal(queue.pending(1), 0)
    gate.resolve()
    await pending
    assert.equal(mutations, 0)
    assert.equal(
        queue.run(1, () => 2, { wait: false }),
        2,
    )
})
