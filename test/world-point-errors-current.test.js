import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'

test('current WorldPoint distinguishes a locked configured point from missing configuration without changing state', () => {
    const f = petModelFixture('world-point-errors-current'),
        state = () => f.state(),
        disk = () => f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id)
    try {
        assert.equal(f.tables.find('errorCode', ErrorCode.PointInvalid).name, '传送点未解锁')
        f.store.transact(f.session.id, 0, (s) => {
            s.tasks = []
            s.taskRecords = f.tables
                .get('task')
                .filter((row) => row.type === 1)
                .map((row) => ({ task_id: row.id, count: 1, time: 1 }))
            Object.assign(s.world, {
                map_id: 263,
                point_id: 26301,
                pos: f.tables.position(f.tables.find('world_borthpos', 26301)).pos,
                points: [],
            })
            delete s.combat
            delete s.storyCampaign
        })
        f.call('WorldPointAck')
        assert(f.tables.find('world_borthpos', 10203))
        const before = structuredClone(state()),
            sql = disk(),
            pending = f.store.pending.get(f.session.id)
        assert.throws(
            () => f.call('WorldPoint', { point_id: 10203 }),
            (error) => error.code === ErrorCode.PointInvalid && error.message === 'Point is not unlocked',
        )
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.equal(f.tables.find('world_borthpos', 0x7fffffff), undefined)
        assert.throws(
            () => f.call('WorldPoint', { point_id: 0x7fffffff }),
            (error) => error.code === ErrorCode.GameConfig && error.message === 'World point configuration is missing',
        )
        assert.deepEqual(state(), before)
        assert.deepEqual(disk(), sql)
        assert.strictEqual(f.store.pending.get(f.session.id), pending)
        assert.deepEqual(state().world.points, [], 'error reporting never unlocks the target')
    } finally {
        f.store.close()
    }
})
