import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { prepareCrisisKeys } from '../src/crisis-keys.js'
import { committedPlayer } from './helpers/committed-player.js'

test('crisis keys use the weekly calendar, preserve old balances and publish only committed refills', () => {
    const monday = Date.parse('2026-12-21T04:00:00+08:00') / 1000
    let now = monday - 1
    const f = achievementFixture('crisis-keys-current', ':memory:', {
        now: () => now,
        storeOptions: { layoutVersion: 5 },
    })
    const online = {}
    const tick = () => f.game.tick(online.id, online)
    const amount = (state, id) => state.player.attr_infos.attrs.find((r) => r.attr_id === id).attr_val
    const balances = (s) => [amount(s, 411), amount(s, 412)]
    try {
        assert.deepEqual(balances(f.state()), ['5', '5'])
        const entry = f.protocol.decode(
            f.protocol.byId.get(5001).rsp,
            f.entryPackets.find((p) => p.id === 5001).payload,
        )
        assert.deepEqual(balances({ player: entry.data }), ['5', '5'])
        const old = {
            player: {
                attr_infos: {
                    attrs: [
                        { attr_id: 411, attr_val: '0' },
                        { attr_id: 412, attr_val: '8' },
                    ],
                },
            },
        }
        assert.deepEqual(prepareCrisisKeys(f.tables, old, now), [])
        assert.deepEqual(balances(old), ['0', '8'])
        prepareCrisisKeys(f.tables, old, now + 2 * 604800)
        assert.deepEqual(balances(old), ['10', '8'])
        assert.deepEqual(prepareCrisisKeys(f.tables, old, now), [])
        f.store.transact(f.session.id, 0, (s) => {
            s.player.attr_infos.attrs.find((r) => r.attr_id === 411).attr_val = '8'
            s.player.attr_infos.attrs.find((r) => r.attr_id === 412).attr_val = '0'
        })
        // The client must actually receive the pre-boundary values. A raw
        // fixture edit alone leaves the original session's sent cache at 5.
        const login = f.protocol.byId.get(5001)
        const frames = f.game.dispatch(online, {
            id: login.id,
            seq: 1,
            payload: f.protocol.encode(login.req, { open_id: 'crisis-keys-current' }),
        })
        assert.deepEqual(
            balances({ player: f.protocol.decode(login.rsp, frames.find((p) => p.id === 5001).payload).data }),
            ['8', '0'],
        )
        now = monday
        const before = structuredClone(f.state()),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (name, value, ...args) {
                if (name === this.byId.get(5008).rsp && value.attr_infos?.attrs?.some((a) => a.attr_id === 412))
                    throw Error('refill rollback')
                return encode.call(this, name, value, ...args)
            }
            assert.throws(tick, /refill rollback/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const attrs = tick()
            .filter((p) => p.id === 5008)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload).attr_infos?.attrs ?? [])
        assert(attrs.some((a) => a.attr_id === 411 && a.attr_val === '10'))
        assert(attrs.some((a) => a.attr_id === 412 && a.attr_val === '5'))
        assert.deepEqual(balances(committedPlayer(f.store, f.session.id).persisted), ['10', '5'])
        const changes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
        const stored = changes()
        tick()
        assert.equal(changes(), stored)
        f.store.transact(f.session.id, 0, (s) => {
            s.player.attr_infos.attrs.find((r) => r.attr_id === 411).attr_val = '18'
        })
        now += 604800
        tick()
        assert.deepEqual(balances(f.state()), ['18', '5'])
    } finally {
        f.store.close()
    }
})
