import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { TeamV2Service } from '../src/team-v2.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { ErrorCode } from '../src/error-codes.js'

test('battle read reuses committed solo metadata and follows own-connection membership writes', () => {
    const store = new Store(':memory:'),
        service = new TeamV2Service(store, new Tables(configuration().tables)),
        c = { id: 1 },
        original = service.memberIndexByPlayer.get,
        roomFor = service.roomFor,
        orphan = () => store.db.prepare('INSERT INTO team_v2_members(player_id,team_id,site) VALUES(1,7,1)').run(),
        remove = () => store.db.prepare('DELETE FROM team_v2_members WHERE player_id=1').run()
    let reads = 0,
        lookups = 0
    service.roomFor = function (...args) {
        lookups++
        return roomFor.apply(this, args)
    }
    service.memberIndexByPlayer.get = function (...args) {
        reads++
        return original.apply(this, args)
    }
    const isOrphan = (e) => e.code === ErrorCode.GameConfig && /Orphan TeamV2 member index/.test(e.message)
    try {
        const solo = service.readBattleRouting(1)
        assert.equal(solo.route, undefined)
        assert.equal(service.observe(c, solo), false)
        assert.equal(reads, 0, 'no second table read for an unchanged solo request')
        orphan()
        assert.throws(() => service.observe(c, solo), isOrphan, 'own-connection writes invalidate the view')
        const joined = service.readBattleRouting(1)
        assert.equal(joined.route.member_team_id, 7)
        assert.throws(() => service.observe(c, joined), isOrphan, 'positive and orphan membership retain validation')
        remove()
        assert.equal(service.readBattleRouting(1).route, undefined, 'a new request sees the committed removal')
        const after = reads
        store.db.transaction(() => assert.equal(service.observe(c, service.readBattleRouting(1)), false))()
        assert.equal(reads, after + 1, 'active SQL transactions do not use the shortcut')
        orphan()
        let rolledBackView
        assert.throws(
            () =>
                store.db.transaction(() => {
                    remove()
                    rolledBackView = service.readBattleRouting(1)
                    throw Error('rollback-read-view')
                })(),
            /rollback-read-view/,
        )
        assert.throws(
            () => service.observe(c, rolledBackView),
            isOrphan,
            'a view made inside a rolled-back transaction is never reused',
        )
        remove()
        const beforeFallback = lookups
        assert.equal(service.observe(c, { id: 1, route: undefined }), false)
        assert.equal(lookups, beforeFallback + 1, 'an unowned hint cannot skip the normal lookup')
    } finally {
        service.memberIndexByPlayer.get = original
        service.roomFor = roomFor
        store.close()
    }
})

test('combined battle projection retains old positive route fields and never bypasses room validation', () => {
    const store = new Store(':memory:'),
        service = new TeamV2Service(store, new Tables(configuration().tables))
    try {
        store.db.prepare('INSERT INTO team_v2_members(player_id,team_id,site) VALUES(1,7,1)').run()
        store.db
            .prepare('INSERT INTO team_v2_rooms(id,revision,payload) VALUES(7,3,?)')
            .run(JSON.stringify({ run_id: 'team-v2-run:7' }))
        store.db
            .prepare('INSERT INTO team_v2_runs(id,team_id,generation,revision,phase,payload) VALUES(?,7,1,4,?,?)')
            .run('team-v2-run:7', 'playing', '{}')
        const { member_team_id, ...route } = service.readBattleRouting(1).route
        assert.equal(member_team_id, 7)
        assert.deepEqual(route, service.runs.routingVersion.get(1))
        assert.throws(
            () => service.observe({ id: 1 }, service.readBattleRouting(1)),
            (e) => e.code === ErrorCode.GameConfig && /Saved TeamV2 room is malformed/.test(e.message),
        )
    } finally {
        store.close()
    }
})
