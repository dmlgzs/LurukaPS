import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { configuration } from '../src/config.js'
import { startServer } from '../src/server.js'
import { SlowRequests } from '../src/slow-requests.js'
import { connectObtClient } from './helpers/obt-tcp-client.js'

const quiet = { info() {}, warn() {}, error() {} }
const rows = (file) =>
    fs.existsSync(file)
        ? fs
              .readFileSync(file, 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line))
        : []
function directory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azur-slow-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}
function hold(ms) {
    const until = performance.now() + ms
    while (performance.now() < until);
}
const slowRequest = (times) => ({
    name: 'CSProtoPing',
    accountId: 1,
    received: 0,
    started: 0,
    answered: 0,
    sent: 0,
    saves: 0,
    saving: 0,
    blocked: 0,
    replyBytes: 1,
    ...times,
})

test('a slow request is recorded with where its time went; a fast one is not', async (t) => {
    const dir = directory(t),
        database = path.join(dir, 'players.sqlite'),
        file = path.join(dir, 'slow-requests.jsonl')
    const server = await startServer(
        {
            ...configuration(),
            host: '127.0.0.1',
            gamePort: 0,
            httpPort: 0,
            database,
            diagnosticsFile: '',
            slowRequestFile: undefined,
            slowRequestMs: 100,
            adminEnabled: false,
        },
        quiet,
    )
    let client, other
    try {
        client = await connectObtClient(server)
        await client.login('slow-request-player')
        const { game, store } = server,
            id = store.db.prepare('SELECT account_id FROM players').pluck().get(),
            original = game.dispatch.bind(game),
            ping = async () => {
                const request = client.send('Ping')
                assert.equal((await client.wait(request.id, request.seq)).error, 0)
            },
            recorded = async (matches) => {
                for (let i = 0; i < 100; i++) {
                    const found = rows(file).find(matches)
                    if (found) return found
                    await new Promise((resolve) => setTimeout(resolve, 20))
                }
                assert.fail(`No entry for ${matches}`)
            }
        await store.flushDeferred()
        for (let i = 0; i < 5; i++) await ping()
        assert.deepEqual(
            rows(file).filter((row) => row.name === 'CSProtoPing'),
            [],
        )

        game.dispatch = (...args) => {
            hold(150)
            return original(...args)
        }
        await ping()
        const computed = await recorded((row) => row.name === 'CSProtoPing')
        assert.equal(computed.cause, 'compute')
        assert.equal(computed.account_id, id)
        assert(computed.compute_ms >= 150 && computed.total_ms >= computed.compute_ms)
        assert(computed.disk_ms < 50)

        // Another connection keeps the writer from starting its transaction.
        other = new Database(database)
        game.dispatch = (...args) => {
            other.exec('BEGIN IMMEDIATE')
            setTimeout(() => other.exec('ROLLBACK'), 250)
            const saved = store.transact(id, 1, (state) => void (state.slowRequestProbe = 1), {
                commitOwner: () => true,
                asyncCommit: true,
            })
            assert.equal(typeof saved?.then, 'function')
            return saved.then(() => original(...args))
        }
        await ping()
        const last = await recorded((row) => row.name === 'CSProtoPing' && row.cause === 'disk')
        await recorded((row) => row.event === 'save' && row.disk_ms >= 150)
        assert.equal(last.saves, 1)
        assert(last.disk_ms >= 150 && last.wait_ms >= last.disk_ms)
        assert(last.compute_ms < 100)
        game.dispatch = original

        // Work outside any request also delays the players.
        await new Promise((resolve) => setTimeout(resolve, 150))
        hold(300)
        await recorded((row) => row.event === 'blocked' && row.blocked_ms >= 150)
    } finally {
        other?.close()
        await client?.close()
        await server.close()
    }
})

test('only a normal start records by default; the setting decides otherwise', () => {
    const names = ['LURUKAPS_SLOW_REQUEST_MS', 'AZUR_SLOW_REQUEST_MS'],
        previous = names.map((name) => process.env[name])
    try {
        for (const name of names) delete process.env[name]
        assert.equal(configuration().slowRequestMs, 0)
        assert.equal(configuration({ recordSlowRequests: true }).slowRequestMs, 50)
        process.env.LURUKAPS_SLOW_REQUEST_MS = '0'
        assert.equal(configuration({ recordSlowRequests: true }).slowRequestMs, 0)
    } finally {
        names.forEach((name, i) => {
            if (previous[i] === undefined) delete process.env[name]
            else process.env[name] = previous[i]
        })
    }
})

test('each entry names the largest part, and time already spent on a save is not counted twice', async (t) => {
    const file = path.join(directory(t), 'slow.jsonl'),
        log = new SlowRequests(file, quiet)
    // The save began before this request arrived.
    log.request(slowRequest({ started: 60, answered: 62, sent: 63, saves: 1, saving: 400 }))
    // Behind other work, not behind a save.
    log.request(slowRequest({ started: 60, answered: 62, sent: 63 }))
    // A save this thread had to run itself.
    log.request(slowRequest({ answered: 80, sent: 80, blocked: 70 }))
    // Handed to the writer, whose answer was quick; the rest was waiting.
    log.request(slowRequest({ waiting: 5, answered: 90, sent: 90, saves: 1, saving: 10 }))
    await log.close()
    assert.deepEqual(
        rows(file).map(({ cause, total_ms, compute_ms, disk_ms }) => [cause, total_ms, compute_ms, disk_ms]),
        [
            ['disk', 63, 2, 60],
            ['wait', 63, 2, 0],
            ['disk', 80, 10, 70],
            ['wait', 90, 5, 10],
        ],
    )
})

test('the log is bounded, can be switched off, and never fails a request', async (t) => {
    const dir = directory(t),
        file = path.join(dir, 'slow.jsonl'),
        log = new SlowRequests(file, quiet, { maxBytes: 600 })
    for (let i = 0; i < 12; i++) {
        log.request(slowRequest({ answered: 60 + i, sent: 60 + i }))
        await log.close()
    }
    assert.equal(rows(file).at(-1).total_ms, 71)
    assert(fs.statSync(file).size <= 600 && fs.statSync(file + '.old').size <= 600)

    const queued = new SlowRequests(path.join(dir, 'queued.jsonl'), quiet, { maxQueued: 3 })
    for (let i = 0; i < 10; i++) queued.request(slowRequest({ answered: 60, sent: 60 }))
    await queued.close()
    assert.equal(rows(queued.filename).filter((row) => row.event === 'request').length, 3)
    assert.equal(rows(queued.filename).find((row) => row.dropped)?.dropped, 7)

    for (const off of [
        new SlowRequests(null, quiet),
        new SlowRequests(path.join(dir, 'off'), quiet, { thresholdMs: 0 }),
    ]) {
        assert.equal(off.enabled, false)
        off.save(1e6, 1)
        await off.close()
    }
    assert.equal(fs.existsSync(path.join(dir, 'off')), false)

    const warnings = [],
        broken = new SlowRequests(path.join(file, 'under-a-file.jsonl'), {
            ...quiet,
            warn: (line) => warnings.push(line),
        })
    broken.request(slowRequest({ answered: 60, sent: 60 }))
    await broken.close()
    assert.equal(broken.enabled, false)
    assert.equal(warnings.length, 1)
})
