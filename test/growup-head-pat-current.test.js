import test from 'node:test'
import assert from 'node:assert/strict'
import { qualifiedGrowupFixture } from './growup-shared-fixture.js'
import { committedPlayer } from './helpers/committed-player.js'
import { ErrorCode } from '../src/error-codes.js'

test('10438 persists the current head-pat flag, acknowledges retries and rolls back a failed activity sync', () => {
    const f = qualifiedGrowupFixture('growup-head-pat-current')
    try {
        const request = { activity_id: 60002 },
            before = structuredClone(f.state()),
            encode = f.protocol.encode
        f.protocol.encode = function (type, value, ...args) {
            if (type === f.protocol.byName.get('CSProtoActivitySync').rsp) throw Error('head-pat-sync-codec')
            return encode.call(this, type, value, ...args)
        }
        try {
            assert.throws(() => f.call('ActivityGrowUpTouchHeadReq', request), /head-pat-sync-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const cash = f.entry().growupFinance.data.cur_money,
            stamina = f.entry().growup.growup_stamina.stamina,
            packets = f.call('ActivityGrowUpTouchHeadReq', request),
            response = f.protocol.byName.get('CSProtoActivityGrowUpTouchHeadReq')
        assert(packets.some((packet) => packet.id === response.id))
        assert.equal(f.entry().growup.is_touch_head, 1)
        assert.equal(f.entry().growupFinance.data.cur_money, cash)
        assert.equal(f.entry().growup.growup_stamina.stamina, stamina)
        const settled = structuredClone(f.entry())
        f.call('ActivityGrowUpTouchHeadReq', request)
        assert.deepEqual(f.entry(), settled)
        f.store.flushPending()
        assert.equal(committedPlayer(f.store, f.session.id).persisted.activities[60002].growup.is_touch_head, 1)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.map_id = 1
        })
        assert.throws(
            () => f.call('ActivityGrowUpTouchHeadReq', request),
            (error) => error.code === ErrorCode.ActivityGrowUpInvalidStage,
        )
    } finally {
        f.store.close()
    }
})
