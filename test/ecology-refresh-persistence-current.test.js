import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'

test('current9193 preserves full refresh output without no-op writes and commits real timeout resets with codec rollback', () => {
    const f = petModelFixture('ecology-refresh-persistence-current'),
        { protocol } = f,
        encode = protocol.encode
    let now = 1796144608
    f.game.clock = () => now
    const sync = protocol.byName.get('CSProtoWorldEcologySync'),
        request = protocol.byName.get('CSProtoWorldEcologyReset'),
        snapshots = (packets) =>
            packets.filter((p) => p.id === sync.id).map((p) => protocol.decode(sync.rsp, p.payload)),
        sample = () => ({
            ...f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            changes: f.store.db.prepare('SELECT total_changes() AS n').get().n,
            logs: f.store.db.prepare('SELECT count(*) AS n FROM request_log').get().n,
        })
    try {
        f.store.transact(f.session.id, 0, (state) => {
            // Qualified big-world checkpoint, not a full main-story replay.
            state.world.map_id = 100
            state.tasks = []
            state.taskRecords = f.tables
                .get('task')
                .filter((r) => r.type === 1)
                .map((r) => ({ task_id: r.id, count: 1, time: now }))
        })
        const first = f.call('WorldEcologyReset'),
            initial = snapshots(first).at(-1),
            ids = f.tables
                .get('world_eep')
                .filter((r) => r.worldMapID === 100)
                .map((r) => r.id)
        assert.deepEqual(
            initial.event_data.map((e) => e.id),
            ids,
        )
        assert(
            first.some((p) => p.id === request.id),
            'Refresh ACK is retained',
        )
        f.store.flushPending()
        const beforePoll = sample(),
            state = f.state()
        now += 10
        const repeated = f.call('WorldEcologyReset')
        assert.deepEqual(snapshots(repeated).at(-1), initial, 'The client still receives the complete stable refresh')
        assert(repeated.some((p) => p.id === request.id))
        assert.deepEqual(sample(), beforePoll, 'No profile, revision or success-log write on a true no-op')
        assert.deepEqual(f.state(), state)
        const event = initial.event_data.find((e) => e.id === 100002),
            template = f.tables.find('world_eep_template', event.template_id)
        assert.equal(template.stepMax, 5)
        assert.equal(template.overtime, 30)
        f.call('WorldEcologyStep', { id: event.id, step: 1 })
        f.store.flushPending()
        const running = f.state(),
            beforeTimeout = sample()
        now += template.overtime
        protocol.encode = function (name, value) {
            if (name === sync.rsp) throw Error('ecology refresh codec rollback')
            return encode.call(this, name, value)
        }
        assert.throws(() => f.call('WorldEcologyReset'), /ecology refresh codec rollback/)
        protocol.encode = encode
        assert.deepEqual(sample(), beforeTimeout)
        assert.deepEqual(f.state(), running)
        const expired = snapshots(f.call('WorldEcologyReset')),
            afterTimeout = sample()
        assert.deepEqual(expired[0].del_event, [event.id])
        assert.equal(expired[0].event_data.length, 0)
        assert.equal(expired[1].event_data.find((e) => e.id === event.id).step, 0)
        assert.equal(expired[1].event_data.find((e) => e.id === event.id).timestamp, now)
        assert.equal(afterTimeout.revision, beforeTimeout.revision + 1)
        assert.equal(afterTimeout.changes, beforeTimeout.changes + 2)
        assert.equal(afterTimeout.logs, beforeTimeout.logs + 1)
        const reset = f.state()
        assert.equal(reset.ecology.refreshed_at, now)
        assert.equal(reset.ecology.progress[event.id].started_at, undefined)
        assert.equal(reset.ecology.events[event.id].triggertimes, running.ecology.events[event.id].triggertimes)
        now += 10
        f.call('WorldEcologyReset')
        assert.deepEqual(sample(), afterTimeout)
        assert.deepEqual(f.state().ecology, reset.ecology)
    } finally {
        protocol.encode = encode
        f.store.close()
    }
})
