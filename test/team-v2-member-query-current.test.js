import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { TeamV2Service } from '../src/team-v2.js'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { ErrorCode } from '../src/error-codes.js'

test('member lookup uses memory outside transactions and retains prepared transactional reads', () => {
    const store = new Store(':memory:'),
        service = new TeamV2Service(store, new Tables(configuration().tables)),
        insert = store.db.prepare('INSERT INTO team_v2_members(player_id,team_id,site) VALUES(1,7,1)'),
        remove = store.db.prepare('DELETE FROM team_v2_members WHERE player_id=1'),
        prepare = store.db.prepare,
        get = service.memberIndexByPlayer.get
    let preparations = 0,
        reads = 0
    store.db.prepare = function (...args) {
        preparations++
        return prepare.apply(this, args)
    }
    service.memberIndexByPlayer.get = function (...args) {
        reads++
        return get.apply(this, args)
    }
    try {
        for (let i = 0; i < 50; i++) assert.equal(service.roomFor(1), null)
        assert.equal(preparations, 0, 'ordinary combat must not recompile an identical membership query')
        assert.equal(reads, 0, 'ordinary no-team reads use the committed memory index')
        store.db.transaction(() => {
            for (let i = 0; i < 50; i++) assert.equal(service.roomFor(1), null)
        })()
        assert.equal(reads, 50, 'transaction-local reads retain the prepared query')
        insert.run()
        assert.throws(
            () => service.roomFor(1),
            (e) => e.code === ErrorCode.GameConfig && /Orphan TeamV2 member index/.test(e.message),
        )
        assert.throws(
            () => store.db.transaction(() => service.roomFor(1))(),
            (e) => e.code === ErrorCode.GameConfig && /Orphan TeamV2 member index/.test(e.message),
        )
        remove.run()
        assert.equal(service.roomFor(1), null, 'a deleted membership is visible on the next lookup')
        store.db.transaction(() => assert.equal(service.roomFor(1), null))()
        assert.equal(reads, 52)
    } finally {
        store.db.prepare = prepare
        service.memberIndexByPlayer.get = get
        store.close()
    }
})
