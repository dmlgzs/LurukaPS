import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('9171 releases empty and occupied cells via 9103 without replaying the whole map', () => {
    const f = achievementFixture('grid-current')
    try {
        const id = 100002,
            negative = { x: -1, y: 0, z: -2 },
            positive = { x: 1, y: 0, z: 1 }
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
            state.worldObjects = {
                ['100:' + id]: { obj_id: id, active: false, complete: true, claims: { private: true } },
                '100:200802': { obj_id: 200802, active: true },
                '101:100003': { obj_id: 100003, complete: true },
                '100:19000001': {
                    obj_id: 19000001,
                    active: true,
                    expand_data: { dynamic_obj: { spawner_id: 753014, expand_id: 0 } },
                    pos: { x: -16001, y: 0, z: -16000 },
                },
            }
        })
        const query = (obj_indexs) => {
            const packets = f.call('ClientQueryGridObjs', { obj_indexs })
            assert.deepEqual(
                packets.map((p) => p.id),
                [9103, 9171],
            )
            const result = f.protocol.decode(f.protocol.byId.get(9103).rsp, packets[0].payload)
            assert.equal(result.cmd, 2)
            assert.equal(result.map_id, 100)
            assert.equal(result.map_info.map_id, 100)
            return result.map_info
        }
        const writes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
        const initial = writes()
        const dynamic = { x: -2, y: 0, z: -1 }
        const cells = query([negative, dynamic, negative])
        assert.deepEqual(cells.obj_indexs, [negative, dynamic])
        assert.deepEqual(
            cells.objs.map((o) => o.obj_id),
            [id, 19000001],
        )
        assert.equal(cells.objs[0].complete, true)
        const empty = query([{}])
        assert.deepEqual(empty.obj_indexs, [{ x: 0, y: 0, z: 0 }])
        assert.deepEqual(empty.objs, [])
        assert.deepEqual(
            query([positive]).objs.map((o) => o.obj_id),
            [200802],
        )
        assert.throws(() => query([negative, positive]), { code: ErrorCode.InvalidArgument })
        assert.throws(() => query([{ y: 1 }]), { code: ErrorCode.InvalidArgument })
        assert.equal(writes(), initial)
        assert.equal(f.state().worldObjects['100:' + id].claims.private, true)
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects['100:' + id].complete = false
        })
        assert.equal(query([negative]).objs[0].complete, false)
    } finally {
        f.store.close()
    }
})
