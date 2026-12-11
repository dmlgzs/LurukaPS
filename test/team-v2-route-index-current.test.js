import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.js'
import { TeamV2Service } from '../src/team-v2.js'
import { Tables } from '../src/player.js'
import { configuration } from '../src/config.js'
import { targetFixture } from './team-v2-target-change-fixture.js'

test('routing snapshots publish committed members, rooms and runs without publishing rollbacks or savepoints', () => {
    const store = new Store(':memory:'),
        teams = new TeamV2Service(store, new Tables(configuration().tables)),
        id = store.login('routing-index', () => ({ value: 0 })).id,
        route = () => teams.readBattleRouting(id).route,
        counters = { projection: 0, members: 0 },
        saved = [],
        install = () => {
            store.db.prepare('INSERT INTO team_v2_members VALUES(?,7,1)').run(id)
            store.db.prepare('INSERT INTO team_v2_rooms VALUES(7,1,?)').run('{"run_id":"team-v2-run:7"}')
            store.db.prepare('INSERT INTO team_v2_runs VALUES(?,7,1,1,?,?)').run('team-v2-run:7', 'playing', '{}')
        },
        phase = (value) =>
            store.db
                .prepare('UPDATE team_v2_runs SET revision=revision+1,phase=? WHERE id=?')
                .run(value, 'team-v2-run:7')
    for (const [name, statement, method] of [
        ['projection', teams.battleRoutingByPlayer, 'get'],
        ['members', teams.routeIndex.memberRows, 'all'],
    ]) {
        const original = statement[method]
        statement[method] = function (...args) {
            counters[name]++
            return original.apply(this, args)
        }
        saved.push(() => (statement[method] = original))
    }
    try {
        assert.equal(route(), undefined)
        store.transact(id, 0, (state) => (state.value = 1))
        assert.equal(route(), undefined)
        assert.deepEqual(counters, { projection: 0, members: 0 }, 'unrelated player commits need no metadata reload')
        assert.throws(
            () =>
                store.transact(id, 1, () => {
                    install()
                    assert.equal(route().phase, 'playing', 'a writer sees its own uncommitted route')
                    throw Error('encode-failed')
                }),
            /encode-failed/,
        )
        assert.equal(route(), undefined)
        assert.equal(counters.members, 0, 'rolled-back membership cannot replace the committed snapshot')
        store.transact(id, 2, install)
        const committed = route()
        assert.equal(committed.phase, 'playing')
        assert.equal(counters.members, 1)
        committed.phase = 'caller-change'
        assert.equal(route().phase, 'playing', 'returned hints cannot poison cached rows')
        const reads = counters.projection
        assert.throws(
            () =>
                store.db.transaction(() => {
                    phase('failed')
                    assert.equal(route().phase, 'failed')
                    throw Error('rollback-run')
                })(),
            /rollback-run/,
        )
        assert.equal(route().phase, 'playing')
        assert.equal(counters.projection, reads + 1, 'rollback retains the cached committed route')
        store.db.transaction(() => {
            phase('loading')
            assert.throws(
                () =>
                    store.db.transaction(() => {
                        phase('failed')
                        throw Error('rollback-savepoint')
                    })(),
                /rollback-savepoint/,
            )
            assert.equal(route().phase, 'loading')
        })()
        assert.equal(route().phase, 'loading')
        assert.equal(counters.members, 1, 'room/run updates do not rescan all members')
        store.db.prepare('UPDATE team_v2_rooms SET revision=revision+1 WHERE id=7').run()
        assert.equal(route().revision, 2)
        assert.throws(() => store.db.exec(`INSERT INTO team_v2_members VALUES(2,7,2),(${id},7,3)`), /UNIQUE/)
        assert.equal(teams.roomFor(2), null, 'an aborted multirow write publishes no partial membership')
        assert.equal(route().revision, 2)
        store.db.prepare('DELETE FROM team_v2_runs WHERE team_id=7').run()
        assert.equal(route().run_id, null)
        store.db.prepare('UPDATE team_v2_members SET team_id=8 WHERE player_id=?').run(id)
        assert.equal(route().member_team_id, 8)
        assert.equal(route().id, null)
        store.db.prepare('DELETE FROM team_v2_rooms WHERE id=7').run()
        store.db.prepare('DELETE FROM team_v2_members WHERE player_id=?').run(id)
        assert.equal(route(), undefined)
        store.db.prepare('INSERT INTO team_v2_members VALUES(2,9,1)').run()
        store.db.prepare('INSERT INTO team_v2_rooms VALUES(9,1,?)').run('invalid-json')
        assert.equal(route(), undefined, 'an unrelated malformed room must not block a solo player')
        assert.throws(() => teams.readBattleRouting(2), /malformed JSON/)
    } finally {
        for (const restore of saved) restore()
        store.close()
    }
})

test('real TeamV2 notification encoding failure leaves the index and saved player unchanged', () => {
    const f = targetFixture({ count: 1 }),
        teams = f.game.teamV2,
        protocol = f.protocol,
        encode = protocol.encode,
        notice = protocol.byName.get('CSProtoTeamV2TeamUpdateNotify').rsp
    try {
        const before = f.state(0)
        assert.equal(teams.readBattleRouting(f.id(0)).route, undefined)
        protocol.encode = function (type, ...args) {
            if (type === notice) throw Error('routing-index-notify-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.create(), /routing-index-notify-codec/)
        assert.deepEqual(f.state(0), before)
        assert.equal(teams.readBattleRouting(f.id(0)).route, undefined)
        assert.equal(teams.roomFor(f.id(0)), null)
        protocol.encode = encode
        const room = f.create()
        assert.equal(teams.readBattleRouting(f.id(0)).route.member_team_id, Number(room.id))
        f.call(0, 'TeamV2DismissTeam', { team_id: room.id })
        assert.equal(teams.readBattleRouting(f.id(0)).route, undefined)
        assert.equal(teams.roomFor(f.id(0)), null)
    } finally {
        protocol.encode = encode
        f.close()
    }
})
