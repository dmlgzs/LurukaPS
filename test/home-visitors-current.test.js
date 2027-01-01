import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
test('7614 shows the online owner separately from guests and follows the home scene', (t) => {
    const f = fixture(t)
    const read = () => f.query(7614, { query_own: true })
    const outside = read()
    assert.equal(outside.creator.pid, f.session.id)
    assert.equal(outside.creator.in_home, false)
    assert.equal(outside.creator.online, true)
    assert.deepEqual(outside.visitors ?? [], [])
    f.call('EnterHome', { creator_id: f.session.id })
    f.store.transact = () => assert.fail('unexpected write')
    assert.equal(read().creator.in_home, true)
    assert.throws(() => f.query(7614, { query_own: false }), { code: ErrorCode.InvalidArgument })
})
function fixture(t) {
    const f = petModelFixture('home-visitor')
    t.after(() => f.store.close())
    const query = (id, request) => {
        const entry = f.protocol.byId.get(id)
        const packets = f.call(entry.name.slice('CSProto'.length), request)
        assert.deepEqual(
            packets.map((p) => p.id),
            [id],
        )
        return f.protocol.decode(entry.rsp, packets[0].payload)
    }
    return { ...f, query }
}
test('7612 returns only recorded visits to the current home', (t) => {
    const f = fixture(t)
    const read = () => f.query(7612, { query_own: true })
    assert.deepEqual(read().records ?? [], [])
    const record = { visitor_pid: 42, visitor_name: Buffer.from('访客').toString('base64'), visit_time: 1799999999 }
    f.store.transact(f.session.id, 0, (s) => {
        s.homeVisitRecords = [record]
    })
    f.store.transact = () => assert.fail('unexpected write')
    assert.deepEqual(read(), { creator_id: f.session.id, records: [record] })
    assert.throws(() => f.query(7612, { query_own: false }), { code: ErrorCode.InvalidArgument })
})
test('7610 counts guests only and does not load the other home', (t) => {
    const f = fixture(t)
    const other = {}
    f.call('EnterGame', { open_id: 'visitor-other' }, other)
    f.store.transact = () => assert.fail('unexpected write')
    f.store.load = () => assert.fail('unexpected account load')
    assert.deepEqual(f.query(7610, { creator_id: other.id }), { creator_id: other.id, visitor_count: 0 })
    assert.throws(() => f.query(7610, { creator_id: 0xffffffff }), { code: ErrorCode.NoPlayerWithTheGivenID })
})
