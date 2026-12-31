import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'

test('10772 import merges partial day and total rewards before world entry without paying again', (t) => {
    const f = petModelFixture('nday-login-receipts')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f,
        now = game.clock()
    const row = (id, progress, state) => ({ id, progress, state })
    const frames = f.entryPackets.filter((p) => p.id !== 10772)
    frames.push(
        game.packet(10772, {
            unlock_day: 3,
            target_infos: [row(10103, 5, 1), row(10204, 2, 0)],
            total_infos: [{ id: 1, state: 0 }],
        }),
    )
    frames.push(
        game.packet(10772, { target_infos: [row(10103, 5, 2), row(10305, 1, 2)], total_infos: [{ id: 1, state: 2 }] }),
    )
    // A decoded partial frame can have a default zero day, and the
    // recorder can repeat a stale pre-claim target or total.
    frames.push(
        game.packet(10772, {
            unlock_day: 0,
            target_infos: [row(10103, 0, 0), row(10204, 1, 0)],
            total_infos: [{ id: 1, state: 0 }],
        }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.deepEqual(capture.missing, [])
    const { state } = captureState({ game, tables, capture, openId: 'nday-import', now })
    const entry = state.activities[70001]
    assert.deepEqual(entry.nday_claims, [10103, 10305])
    assert.deepEqual(entry.nday_finished, [10103, 10305])
    assert.deepEqual(entry.nday_totals, [1])
    assert.equal(entry.nday_progress[10204], 2)
    assert.equal(entry.opened, now - 2 * 86400)
    f.store.transact(f.session.id, 0, (s) => {
        s.tasks = []
        s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
        game.systemUnlocks.prepare(s)
        s.activities[70001] = entry
    })
    const claim = (reward_type, reward_param) => {
        const ps = f.call('GetNDayReward', { reward_type, reward_param })
        return protocol.decode(protocol.byId.get(10771).rsp, ps.find((p) => p.id === 10771).payload).rewards
    }
    assert.deepEqual(claim(0, 1), [])
    assert.deepEqual(claim(1, 1), [])
    assert.deepEqual(f.state().activities[70001].nday_totals, [1])
})
