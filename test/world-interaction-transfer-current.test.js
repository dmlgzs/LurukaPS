import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { petModelFixture } from './pet-model-fixture.js'
import { TaskGraphs, acceptTask, makeNode } from '../src/tasks.js'
import { ErrorCode } from '../src/error-codes.js'
import { adminTeleportRows } from '../src/admin-points.js'

test('current office interaction resolves its declared same-scene point without unlocking waypoints or advancing the task', () => {
    const f = petModelFixture('world-interaction-transfer-current'),
        encode = f.protocol.encode,
        state = () => f.state(),
        request = { point_id: 26303, is_stuck: false, client_trans_data: 0, is_keep_playable: false }
    try {
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1 && row.id !== 102025)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            delete s.pendingTaskScene
            delete s.pendingTaskStorySync
            const graph = new TaskGraphs(f.tables).get(102025),
                task = acceptTask(graph, s, 1800000000)
            task.nodes = [makeNode(graph, 16, s)]
            task.nodes[0].client_before = true
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 26301)))
            s.world.pos = { x: 13380, y: 1786, z: 10110 }
            s.world.points = []
            delete s.combat
            delete s.storyCampaign
        })
        f.call('WorldPointAck')
        const protocol = f.protocol.byName.get('CSProtoWorldPoint')
        assert.equal(
            createHash('sha256').update(f.protocol.encode(protocol.req, request)).digest('hex'),
            '7b9ef075bba00acb3148834601ef9dfb4dbe3ffd222d5facf70934c163cef164',
        )
        const before = structuredClone(state()),
            sql = f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
        let intercepted = false
        f.protocol.encode = function (type, value, ...args) {
            if (type === protocol.rsp) {
                intercepted = true
                throw Error('office-transfer-codec')
            }
            return encode.call(this, type, value, ...args)
        }
        assert.throws(() => f.call('WorldPoint', request), /office-transfer-codec/)
        f.protocol.encode = encode
        assert(intercepted)
        assert.deepEqual(state(), before)
        assert.deepEqual(
            f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            sql,
        )
        const packets = f.call('WorldPoint', request)
        assert(packets.some((p) => p.id === 9132))
        assert.equal(state().world.map_id, 263)
        assert.deepEqual(state().world.pos, f.tables.position(f.tables.find('world_borthpos', 26303)).pos)
        assert.deepEqual(state().world.points, [])
        assert.deepEqual(state().tasks, before.tasks)
        assert.deepEqual(state().player, before.player)
        assert.deepEqual(state().pets, before.pets)
        assert.equal(state().worldPointRewardRevision, before.worldPointRewardRevision)
        assert.throws(() => f.call('WorldPoint', { ...request, point_id: 10203 }), /Point is not unlocked/)
        assert.throws(() => f.call('WorldPoint', { ...request, is_keep_playable: true }), /Point is not unlocked/)
        f.store.transact(f.session.id, 0, (s) => {
            s.worldObjects ??= {}
            s.worldObjects['263:1400004'] = { obj_id: 1400004, active: false }
        })
        assert.throws(() => f.call('WorldPoint', request), /Point is not unlocked/)
        f.store.transact(f.session.id, 0, (s) => {
            delete s.worldObjects['263:1400004']
            s.world.pos = { x: 50000, y: 0, z: 0 }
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

test('same-scene interaction accepts 3-component borthPoint 26304 and still rejects malformed borthPoint rows', () => {
    const f = petModelFixture('world-interaction-transfer-26304'),
        state = () => f.state(),
        point = f.tables.find('world_borthpos', 26304),
        request = { point_id: 26304, is_stuck: false, client_trans_data: 0, is_keep_playable: false }
    try {
        assert.equal(String(point.borthPoint).split('|').length, 3)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(s.world, f.tables.position(f.tables.find('world_borthpos', 26301)))
            s.world.pos = { x: 12001, y: 1784, z: 8363 }
            s.world.points = []
            delete s.combat
            delete s.storyCampaign
        })
        f.call('WorldPointAck')
        const packets = f.call('WorldPoint', request)
        assert(packets.some((p) => p.id === 9132))
        assert.equal(state().world.map_id, 263)
        assert.equal(state().world.point_id, 26304)
        assert.deepEqual(state().world.pos, { x: 12001, y: 1787, z: 8569 })
        assert.equal(state().world.angle, 0)
        assert.deepEqual(state().world.points, [])
        assert(adminTeleportRows(f.tables).some((row) => row.id === 26304))
        for (const bad of ['', '1|2', '1|2|', '1| |3', '1|2|3|4', '1|2|NaN', '1|2|3|4|5|Infinity'])
            assert.throws(() => f.tables.position({ ...point, borthPoint: bad }), /Invalid borthPoint 26304/)
    } finally {
        f.store.close()
    }
})
