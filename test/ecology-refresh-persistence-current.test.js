import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import timeoutPolicy from '../configs/ecology-timeout-policy.json' with { type: 'json' }
import { ErrorCode } from '../src/error-codes.js'

test('current ecology timeout policy defaults off and retains overdue progress through steps, refresh and reward', () => {
    assert.equal(timeoutPolicy.enabled, false)
    const f = petModelFixture('ecology-timeout-policy-disabled'),
        id = 100002
    let now = 1800000000
    f.game.clock = () => now
    const snapshots = (packets) =>
        packets.filter((p) => p.id === 9190).map((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload))
    try {
        f.store.transact(f.session.id, 0, (state) => {
            state.world.map_id = 100
        })
        f.call('WorldEcologyReset')
        f.call('WorldEcologyStep', { id, step: 1 })
        const template = f.tables.find('world_eep_template', f.state().ecology.events[id].template_id),
            started = f.state().ecology.progress[id].started_at
        now += template.overtime + 1
        f.call('WorldEcologyStep', { id, step: 2 })
        assert.equal(f.state().ecology.progress[id].started_at, started)
        f.store.flushPending()
        const before = f.state(),
            changes = f.store.db.prepare('SELECT total_changes() AS n').get().n,
            syncs = snapshots(f.call('WorldEcologyReset'))
        assert.equal(syncs.length, 1)
        assert(!syncs[0].del_event.includes(id))
        assert.equal(syncs[0].event_data.find((event) => event.id === id).step, 2)
        assert.deepEqual(f.state(), before)
        assert.equal(f.store.db.prepare('SELECT total_changes() AS n').get().n, changes)
        assert.throws(
            () => f.call('WorldEcologyStep', { id, step: template.stepMax + 1 }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        assert.throws(
            () => f.call('WorldEcologyGetReward', { id }),
            (error) => error.code === ErrorCode.WorldEcologyCannotReward,
        )
        for (let step = 3; step <= template.stepMax; step++) f.call('WorldEcologyStep', { id, step })
        assert.equal(f.state().ecology.progress[id].ready, false)
        now += template.overtime + 1
        f.call('WorldEcologyReset')
        assert.equal(f.state().ecology.progress[id].terminal_reports, 1)
        f.call('WorldEcologyStep', { id, step: template.stepMax })
        assert.equal(f.state().ecology.progress[id].ready, true)
        f.call('WorldEcologyGetReward', { id })
        assert.equal(f.state().ecology.progress[id].claimed, true)
        const claimed = f.state(),
            repeated = f.call('WorldEcologyGetReward', { id }),
            reward = repeated.find((p) => p.id === 9192)
        assert.deepEqual(f.protocol.decode(f.protocol.byId.get(reward.id).rsp, reward.payload).rewards, [])
        assert.deepEqual(f.state(), claimed)
    } finally {
        f.store.close()
    }
})

test('current9193 preserves full refresh output without no-op writes and commits real timeout resets with codec rollback', () => {
    const previous = timeoutPolicy.enabled
    timeoutPolicy.enabled = true
    const f = petModelFixture('ecology-refresh-persistence-current'),
        { protocol } = f,
        encode = protocol.encode
    let now = 1800000000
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
            // Only ecology needs a map; fabricated story completion activates unrelated systems.
            state.world.map_id = 100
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
        const running = f.state()
        now += template.overtime
        assert.throws(
            () => f.call('WorldEcologyStep', { id: event.id, step: 2 }),
            (error) => error.code === ErrorCode.WorldInvalidEcology,
        )
        const beforeTimeout = sample()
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
        // Player revision and request log, plus the ecology head and event in v5.
        assert.equal(afterTimeout.changes, beforeTimeout.changes + (f.store.layoutVersion === 5 ? 4 : 2))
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
        timeoutPolicy.enabled = previous
        protocol.encode = encode
        f.store.close()
    }
})
