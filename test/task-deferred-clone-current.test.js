import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { TaskGraphs, makeNode } from '../src/tasks.js'
import { savedRow } from './helpers/committed-player.js'

test('deferred task fork isolates pending metadata through ACK codec rollback while preserving aliases and exact IDs', () => {
    const f = achievementFixture('task-deferred-clone-current', ':memory:', { storeOptions: { layoutVersion: 4 } }),
        request = { task_id: 106023, node_id: 10 },
        entry = f.protocol.byName.get('CSProtoTaskClientBefore'),
        original = f.game.handlers.get(entry.id),
        encode = f.protocol.encode,
        disk = () => savedRow(f.store, f.session.id)
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.player.basic_info.lv = 70
            const graph = new TaskGraphs(f.tables).get(request.task_id)
            s.tasks = [
                {
                    task_id: request.task_id,
                    nodes: [{ ...makeNode(graph, request.node_id, s), client_before: true }],
                    finish_nodes: [],
                    reward_nodes: [],
                    client_trace: true,
                },
            ]
        })
        // Establish normal observers/system projections before the isolated
        // pending-state rollback check, without replaying a story chapter.
        f.call('TaskClientBefore', request)
        f.store.transact(
            f.session.id,
            0,
            (s) => {
                const shared = { values: [0] }
                s.deferredCloneFixture = {
                    left: shared,
                    right: shared,
                    optional: undefined,
                    exactId: '18446744073709551615',
                }
            },
            { defer: true },
        )
        const pending = f.store.pending.get(f.session.id),
            before = f.state(),
            saved = disk()
        assert(pending)
        f.game.handlers.set(entry.id, (c, r) => {
            const result = original(c, r),
                data = c.state.deferredCloneFixture
            assert.equal(data.left, data.right, 'shared references inside the private draft remain shared')
            assert(Object.hasOwn(data, 'optional'))
            assert.equal(data.optional, undefined)
            assert.equal(data.exactId, '18446744073709551615')
            data.left.values.push(1)
            return result
        })
        let intercepted = false
        f.protocol.encode = function (type, ...args) {
            if (type === entry.rsp) {
                intercepted = true
                throw Error('deferred-task-ack-codec')
            }
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('TaskClientBefore', request), /deferred-task-ack-codec/)
        assert(intercepted)
        assert.equal(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), saved)
        assert.deepEqual(pending.state.deferredCloneFixture.left.values, [0])
        f.protocol.encode = encode
        const packets = f.call('TaskClientBefore', request),
            changed = f.store.pending.get(f.session.id)
        assert(packets.some((row) => row.id === entry.id))
        assert(packets.findIndex((row) => row.id === 9853) < packets.findIndex((row) => row.id === entry.id))
        assert.notEqual(changed.state.deferredCloneFixture, pending.state.deferredCloneFixture)
        assert.equal(changed.state.deferredCloneFixture.left, changed.state.deferredCloneFixture.right)
        assert.deepEqual(changed.state.deferredCloneFixture.left.values, [0, 1])
        assert.deepEqual(pending.state.deferredCloneFixture.left.values, [0])
        assert.deepEqual(disk(), saved, 'metadata remains deferred rather than adding another SQL write')
        f.store.flushPending()
        const durable = JSON.parse(disk().state).deferredCloneFixture
        assert.equal(durable.exactId, '18446744073709551615')
        assert.deepEqual(durable.left.values, [0, 1])
    } finally {
        f.protocol.encode = encode
        f.game.handlers.set(entry.id, original)
        f.store.close()
    }
})
