import test from 'node:test'
import assert from 'node:assert/strict'
import { ornamentFixture } from './helpers/ornament-fixture.js'
import { nextOrnamentLevel } from '../src/ornament-upgrade.js'
import { grantRewards } from '../src/rewards.js'
import { ErrorCode } from '../src/error-codes.js'

test('real dispatch queues same-player writes, keeps ping immediate and never leaks a synchronous admin lease', async () => {
    const f = ornamentFixture('request-kernel-dispatch', { layoutVersion: 5 }),
        gate = Promise.withResolvers()
    try {
        const item = f.state().ornaments[0],
            plan = nextOrnamentLevel(f.tables, item)
        f.store.transact(f.session.id, 0, (state) => grantRewards(f.tables, state, plan.costs))
        const first = f.game.requests.run(f.session.id, () => gate.promise)
        const upgrade = f.call('UpgradeOrnament', { u32: item.guid })
        assert.equal(typeof upgrade.then, 'function')
        assert.equal(f.state().ornaments[0].lv ?? 0, 0)
        const ping = f.call('Ping', { client_ts: '1' })
        assert(Array.isArray(ping))
        assert.equal(f.protocol.decode(f.protocol.byId.get(ping[0].id).rsp, ping[0].payload).client_ts, '1')
        let mutations = 0,
            audits = 0
        assert.throws(
            () =>
                f.store.withCommitHook(
                    f.session.id,
                    () => audits++,
                    () => f.game.dispatchAdminEdit(f.session, () => mutations++),
                ),
            (error) => error.code === ErrorCode.SysBusy,
        )
        assert.equal(f.game.requests.pending(f.session.id), 1)
        gate.resolve()
        await first
        assert(Array.isArray(await upgrade))
        assert.equal(f.state().ornaments[0].lv, 1)
        assert.equal(mutations, 0)
        assert.equal(audits, 0)
        assert.equal(f.game.requests.owners, 0)
        const entry = f.protocol.byName.get('CSProtoUpgradeOrnament')
        assert.throws(
            () =>
                f.game.dispatch(
                    f.session,
                    {
                        id: entry.id,
                        seq: 300,
                        payload: f.protocol.encode(entry.req, { u32: item.guid }),
                    },
                    () => false,
                ),
            (error) => error.code === ErrorCode.PlayerNotOnline,
        )
        assert.equal(f.state().ornaments[0].lv, 1)
    } finally {
        gate.resolve()
        f.store.close()
    }
})
