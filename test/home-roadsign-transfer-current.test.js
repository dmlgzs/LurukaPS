import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { WorldObjectCatalog } from '../src/world-objects.js'
import { ErrorCode } from '../src/error-codes.js'

test('current home roadsign resolves repeated interaction73 tuples without unlocking points or accepting remote signs', () => {
    const f = petModelFixture('home-roadsign-transfer-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        world = new WorldObjectCatalog(f.tables),
        sign = world.object(701, 200002),
        request = { point_id: 70105, is_stuck: false, client_trans_data: 0, is_keep_playable: false }
    try {
        assert.equal(f.tables.get('game').find((r) => r.title === 'HOME_ID').value, '701')
        assert.equal(f.tables.find('world_interact', 73).interactAction, 73)
        assert.equal(sign.row.interactOverrideParams, '73#70103|73#70104|73#70105')
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables
                .get('task')
                .filter((r) => r.type === 1)
                .map((r) => ({ task_id: r.id, count: 1, time: 1 }))
            // Independent established-home checkpoint; do not start an
            // unrelated invitation tutorial during the transport assertion.
            s.taskRecords.push(...[404001, 404002].map((task_id) => ({ task_id, count: 1, time: 1 })))
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 70106)))
            s.world.pos = { ...sign.pos }
            s.world.points = []
            delete s.combat
        })
        f.call('WorldPointAck')
        const before = structuredClone(state()),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            reply = f.protocol.byName.get('CSProtoWorldPoint').rsp
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === reply) {
                intercepted = true
                throw Error('roadsign-transfer-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('WorldPoint', request), /roadsign-transfer-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sql,
        )
        f.call('WorldPoint', request)
        assert.deepEqual(
            state().world.pos,
            f.tables.position(f.tables.find('world_borthpos', 70105)).pos,
            'the third duplicate73 operation uses its own parameter tuple',
        )
        assert.deepEqual(state().world.points, [])
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().home, before.home)
        assert.deepEqual(state().tasks, before.tasks)
        f.store.transact(f.session.id, 0, (s) => {
            s.world.pos = { ...sign.pos }
        })
        assert.throws(
            () => f.call('WorldPoint', { ...request, point_id: 70106 }),
            (e) => e.code === ErrorCode.InteractDistanceTooFar,
            'a target declared only by distant signs is not a local choice',
        )
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects ??= {}
            s.worldObjects['701:200002'] = { obj_id: 200002, active: false }
        })
        assert.throws(
            () => f.call('WorldPoint', request),
            (e) => e.code === ErrorCode.InteractDistanceTooFar,
        )
        assert.deepEqual(state().world.points, [])
    } finally {
        f.protocol.encode = encode
        f.store.close()
    }
})
