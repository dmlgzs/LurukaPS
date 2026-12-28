import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { Store } from '../src/store.js'
import { TeamV2Service } from '../src/team-v2.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'
import { savedRow } from './helpers/committed-player.js'

test('file reads retain committed membership visibility and durable/deferred rollback', (t) => {
    const data = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data')
    fs.mkdirSync(data, { recursive: true })
    const directory = fs.mkdtempSync(path.join(data, 'test-file-read-')),
        file = path.join(directory, 'isolated.sqlite'),
        store = new Store(file),
        external = new Database(file),
        service = new TeamV2Service(store, new Tables(configuration().tables)),
        account = store.login('file-read-visibility-test', () => ({ value: 0 })),
        id = account.id,
        disk = () => JSON.parse(savedRow(external, id).state),
        // Raw file reads retain immediate visibility; the process routing index
        // deliberately adopts external writes only after reopening the Store.
        read = () => ({ route: service.battleRoutingByPlayer.get(id) })
    try {
        const mapped = store.db.pragma('mmap_size', { simple: true })
        assert(Number.isSafeInteger(mapped) && mapped >= 0)
        t.diagnostic(`SQLite mapping bytes: ${mapped}`)
        assert.equal(store.db.pragma('journal_mode', { simple: true }), 'delete')
        assert.equal(read().route, undefined)
        external.prepare('INSERT INTO team_v2_members(player_id,team_id,site) VALUES(?,7,1)').run(id)
        const joined = read()
        assert(joined.route, 'a committed membership must be visible on the next request')
        assert.equal(joined.route.member_team_id, 7, 'new request sees another connection commit')
        assert.equal(service.readBattleRouting(id).route, undefined, 'external writes do not update the process index')
        const reopened = new Store(file)
        try {
            const fresh = new TeamV2Service(reopened, new Tables(configuration().tables))
            assert.equal(fresh.readBattleRouting(id).route.member_team_id, 7, 'reopening loads external changes')
        } finally {
            reopened.close()
        }
        assert.throws(
            () => store.db.transaction(() => service.observe({ id }, joined))(),
            (e) => e.code === ErrorCode.GameConfig && /Orphan TeamV2 member index/.test(e.message),
        )
        assert.throws(
            () =>
                external.transaction(() => {
                    external.prepare('DELETE FROM team_v2_members WHERE player_id=?').run(id)
                    throw Error('external-rollback')
                })(),
            /external-rollback/,
        )
        assert.equal(read().route.member_team_id, 7)
        external.prepare('DELETE FROM team_v2_members WHERE player_id=?').run(id)
        assert.equal(read().route, undefined)

        const options = { defer: true, fork: (base) => ({ ...base }) }
        store.transact(id, 1, (state) => (state.value = 1), options)
        const pending = store.pending.get(id)
        assert.equal(disk().value, 0, 'deferred update is not published to another reader')
        for (const mode of [options, {}])
            assert.throws(
                () =>
                    store.transact(
                        id,
                        2,
                        (state) => {
                            state.value = 2
                            throw Error('encode-failed')
                        },
                        mode,
                    ),
                /encode-failed/,
            )
        assert.equal(store.pending.get(id), pending)
        assert.equal(
            store.read(id, (state) => state.value),
            1,
        )
        assert.equal(disk().value, 0)
        store.flushPending()
        assert.equal(disk().value, 1, 'successful flush publishes only the accepted value')
        assert.equal(store.pending.has(id), false)
    } finally {
        external.close()
        store.close()
        fs.unlinkSync(file)
        fs.rmdirSync(directory)
    }
})
