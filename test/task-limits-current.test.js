import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { modelCommand } from './pet-model-fixture.js'
import { ErrorCode } from '../src/error-codes.js'
import { registerTasks } from '../src/handlers/tasks.js'
import { verifyClientCondition } from '../src/task-limits.js'

const id = 330001,
    request = { key: 1101, args: [id, 1] }
const confirm = (f) => f.call('ClientBehaviourRecord', request)
const trace = (f) => f.call('TaskClientTrace', { task_id: id, is_trace: true })
function verified(f) {
    const frames = f.call('VerifyClientCondition', request)
    assert.deepEqual(
        frames.map((p) => p.id),
        [9917],
    )
    return f.protocol.decode('SCClientConditionVerifyRsp', frames[0].payload).success
}

function fixture(t) {
    const f = achievementFixture('side-task-limit', ':memory:', {
        prepareTables(tables) {
            tables.cache.set(
                'task',
                tables.get('task').map((row) => (row.id === id ? { ...row, limitcondition_id: '1007|2003' } : row)),
            )
            tables.cache.set('task_limitcondition', [
                { id: 1007, limitType: 1, limitCondition: '2554#101#1' },
                { id: 2003, limitType: 2, limitCondition: '2007#106023' },
            ])
        },
    })
    t.after(() => f.store.close())
    return f
}

test('9917 reads a task confirmation without a write and 9904 never bypasses a hard map gate', (t) => {
    const f = fixture(t)
    const changes = () => f.store.db.prepare('SELECT total_changes() AS n').get().n
    const before = changes()
    assert.equal(verified(f), false)
    assert.equal(changes(), before)
    assert.throws(() => confirm(f), { code: ErrorCode.PlayerTaskNotFound })
    f.call('TaskAccept', { u32: id })
    assert.throws(() => trace(f), { code: ErrorCode.TaskPreCondition })
    assert.throws(() => confirm(f), { code: ErrorCode.TaskPreCondition })
    assert.equal(verified(f), false)
    f.call('GMCommand', modelCommand('level', [25]))
    assert.throws(() => trace(f), { code: ErrorCode.TaskPreCondition })
    const task = structuredClone(f.state().tasks.find((row) => row.task_id === id))
    confirm(f)
    confirm(f)
    assert.equal(verified(f), true)
    assert.deepEqual(
        f.state().tasks.find((row) => row.task_id === id),
        task,
    )
    assert.ok(!f.state().taskRecords?.some((row) => row.task_id === 106023))
    trace(f)
    assert.equal(f.state().tasks.find((row) => row.task_id === id).client_trace, true)
    const epoch = f.state().taskEpochs[id]
    // 9851 has no confirmed request schema. Exercise only its local handler.
    const handlers = new Map()
    registerTasks((name, fn) => handlers.set(name, fn), f.tables)
    f.store.transact(f.session.id, 0, (state) => {
        handlers.get('TaskAbandon')({ state, push: () => {} }, { u32: id })
    })
    f.call('TaskAccept', { u32: id })
    assert.equal(f.state().taskEpochs[id], epoch + 1)
    assert.equal(verified(f), true)
    trace(f)
    const updated = Object.create(f.tables)
    updated.find = (name, key) =>
        name === 'task_limitcondition' && key === 2003
            ? { id: key, limitType: 2, limitCondition: '2007#110303' }
            : f.tables.find(name, key)
    assert.equal(verifyClientCondition({ tables: updated, state: f.state() }, request).success, false)
    assert.throws(() => f.call('VerifyClientCondition', { key: 1101, args: [id, 0] }), {
        code: ErrorCode.InvalidArgument,
    })
})

test('natural prerequisite completion permits tracing without manufacturing a soft confirmation', (t) => {
    const f = fixture(t)
    f.call('TaskAccept', { u32: id })
    f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.lv = 25
        s.taskRecords = [...(s.taskRecords ?? []), { task_id: 106023, count: 1, time: 1799999999 }]
    })
    trace(f)
    assert.equal(verified(f), false)
})
