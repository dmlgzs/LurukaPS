import test from 'node:test'
import assert from 'node:assert/strict'
import { RequestKernel } from '../src/request-kernel.js'
import { RequestEffects } from '../src/request-effects.js'
import { ErrorCode } from '../src/error-codes.js'

function fixture({ commit, project, invalidate = () => {} } = {}) {
    const rows = new Map([
            ['gear', Object.freeze({ lv: 0 })],
            ['progress', Object.freeze({ count: 0 })],
        ]),
        log = []
    let revision = 1
    const kernel = new RequestKernel({
        repository: {
            open(owner) {
                log.push('open')
                const version = revision
                return {
                    owner,
                    revision: version,
                    read: (source, key) => rows.get(key),
                    invalidate,
                    prepare(changes) {
                        log.push('prepare')
                        assert.equal(changes.revision, revision)
                        return {
                            commit() {
                                log.push('commit')
                                return commit?.(changes)
                            },
                            publish() {
                                log.push('publish')
                                assert.equal(revision, version)
                                for (const row of changes.rows) rows.set(row.key, row.after)
                                revision++
                            },
                        }
                    },
                }
            },
        },
        effects: new RequestEffects([
            {
                id: 'gear-progress',
                facts: ['enhanced'],
                run(work, changes) {
                    const old = work.get('state', 'progress')
                    work.patch('state', 'progress', { count: old.count + changes.facts.length })
                },
            },
        ]),
        project(view, result) {
            log.push('encode')
            assert.equal(view.patch, undefined, 'wire projection only receives a read view')
            return project?.(view, result) ?? { result, level: view.get('state', 'gear').lv }
        },
    })
    let commands = 0
    const command = (work) => {
        commands++
        work.patch('state', 'gear', { lv: work.get('state', 'gear').lv + 1 })
        work.fact('enhanced', { guid: 'gear' })
        return 'ok'
    }
    return {
        kernel,
        rows,
        log,
        command,
        get commands() {
            return commands
        },
        get revision() {
            return revision
        },
    }
}

test('kernel applies required effects and encodes before commit; publication precedes success', () => {
    const f = fixture()
    assert.deepEqual(f.kernel.execute(12345678901, f.command), { result: 'ok', level: 1 })
    assert.deepEqual(f.log, ['open', 'encode', 'prepare', 'commit', 'publish'])
    assert.deepEqual(f.rows.get('progress'), { count: 1 })
    assert.equal(f.revision, 2)
    assert.equal(f.kernel.owners, 0)
})

test('a suspended route retains its owner lane and reenters command execution without self-queueing', async () => {
    const f = fixture(),
        gate = Promise.withResolvers()
    let retained
    const first = f.kernel.run(
            1,
            (yieldRoute) => {
                retained = yieldRoute
                return yieldRoute(gate.promise, () => f.kernel.execute(1, f.command))
            },
            undefined,
            { suspend: true },
        ),
        second = f.kernel.execute(1, f.command)
    assert.equal(f.commands, 0)
    assert.equal(
        f.kernel.run(2, () => 'independent'),
        'independent',
    )
    gate.resolve()
    assert.equal((await first).level, 1)
    assert.equal((await second).level, 2)
    assert.equal(f.kernel.owners, 0)
    assert.throws(() => retained(Promise.resolve(), () => f.command), /cannot suspend/)
})

test('ownership is rechecked after a route barrier before any private command is opened', async () => {
    const f = fixture(),
        gate = Promise.withResolvers()
    let online = true
    const result = f.kernel.run(
        1,
        (yieldRoute) => yieldRoute(gate.promise, () => f.kernel.execute(1, f.command)),
        () => online,
        { suspend: true },
    )
    online = false
    gate.resolve()
    await assert.rejects(result, (error) => error.code === ErrorCode.PlayerNotOnline)
    assert.equal(f.commands, 0)
    assert.deepEqual(f.log, [])
    assert.equal(f.kernel.owners, 0)
})

test('an owned dispatch can enter its work unit directly while nested business commands are rejected', () => {
    const f = fixture()
    assert.deepEqual(
        f.kernel.run(1, () => f.kernel.execute(1, f.command)),
        { result: 'ok', level: 1 },
    )
    assert.equal(f.kernel.owners, 0)
    assert.throws(() => f.kernel.execute(1, () => f.kernel.execute(1, f.command)), /Nested player command/)
    assert.equal(f.rows.get('gear').lv, 1)
    assert.equal(f.kernel.owners, 0)
})

test('codec and SQL failures do not publish, mutate progress or rerun the command', async () => {
    for (const options of [
        {
            project: () => {
                throw Error('codec failed')
            },
        },
        {
            commit: () => {
                throw Error('SQL failed')
            },
        },
        { commit: () => Promise.reject(Error('writer failed')) },
    ]) {
        const f = fixture(options)
        await assert.rejects(async () => f.kernel.execute(1, f.command), /failed/)
        assert.equal(f.commands, 1)
        assert.equal(f.rows.get('gear').lv, 0)
        assert.equal(f.rows.get('progress').count, 0)
        assert.equal(f.revision, 1)
        assert(!f.log.includes('publish'))
        assert.equal(f.kernel.owners, 0)
    }
})

test('same-owner reads and commands wait for publication, different owners have independent lanes', async () => {
    const gate = Promise.withResolvers(),
        f = fixture({ commit: () => gate.promise })
    const first = f.kernel.execute(1, f.command)
    const read = f.kernel.run(1, () => f.rows.get('gear').lv)
    assert.equal(
        f.kernel.run(2, () => 20),
        20,
    )
    assert.equal(f.rows.get('gear').lv, 0)
    assert.equal(f.kernel.pending(1), 1)
    gate.resolve()
    assert.deepEqual(await first, { result: 'ok', level: 1 })
    assert.equal(await read, 1)
    assert.equal(f.kernel.owners, 0)
})

test('stale queued ownership is checked before opening state; a completed commit still publishes', async () => {
    const gate = Promise.withResolvers(),
        f = fixture({ commit: () => gate.promise })
    let active = true
    const first = f.kernel.execute(1, f.command, { isCurrent: () => active })
    const second = f.kernel.execute(1, f.command, { isCurrent: () => active })
    active = false
    gate.resolve()
    await first
    await assert.rejects(second, (error) => error.code === ErrorCode.PlayerNotOnline)
    assert.equal(f.commands, 1)
    assert.equal(f.revision, 2)
    assert.equal(f.log.filter((entry) => entry === 'open').length, 1)
})

test('async commands are aborted before commit and cannot mutate retained work after awaiting', async () => {
    const f = fixture(),
        gate = Promise.withResolvers()
    let escaped
    assert.throws(
        () =>
            f.kernel.execute(1, async (work) => {
                escaped = work
                await gate.promise
                work.patch('state', 'gear', { lv: 30 })
            }),
        /Asynchronous request mutation/,
    )
    gate.resolve()
    await new Promise(setImmediate)
    assert.equal(escaped.stats.status, 'aborted')
    assert.equal(f.rows.get('gear').lv, 0)
    assert(!f.log.includes('commit'))
})

test('post-commit publication failure invalidates state and is never presented as a rollback', async () => {
    let invalidated
    const f = fixture({
        invalidate: (error) => {
            invalidated = error
        },
    })
    const open = f.kernel.repository.open
    f.kernel.repository.open = (...args) => {
        const snapshot = open(...args),
            prepare = snapshot.prepare
        snapshot.prepare = (...params) => {
            const prepared = prepare(...params)
            prepared.publish = () => {
                throw Error('cache publication failed')
            }
            return prepared
        }
        return snapshot
    }
    assert.throws(() => f.kernel.execute(1, f.command), /cache publication failed/)
    assert.equal(invalidated.message, 'cache publication failed')
    assert.equal(f.commands, 1)
    assert.equal(f.kernel.owners, 0)
})
