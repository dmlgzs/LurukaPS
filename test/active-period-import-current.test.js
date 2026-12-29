import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { initialActiveSnapshot, recordActiveProgress } from '../src/daily-active.js'

test('6601 and 6602 restore the captured week once, retain claims, and drop only expired period counters', (t) => {
    const f = petModelFixture('active-import-periods')
    t.after(() => f.store.close())
    const { tables, protocol, game } = f
    const now = 1797342616
    const task = (task_id, task_value, task_status = 0) => ({ task_id, task_value, task_status })
    const group = (task_type, task_infos, active_value = 0, reward_ids = []) => ({
        task_type,
        task_infos,
        active_value,
        reward_ids,
    })
    const frames = f.entryPackets
        .filter((p) => ![6601, 6602].includes(p.id))
        .map((p) => {
            if (p.id !== 5001) return p
            const body = protocol.decode(protocol.byId.get(5001).rsp, p.payload)
            return game.packet(5001, { ...body, time: now })
        })
    frames.push(
        game.packet(6602, { task_infos: [task(1, 1, 1)] }),
        game.packet(6601, {
            group_infos: [
                group(1, [task(1, 1, 2), task(2, 40)], 20, [1]),
                group(2, [task(1001, 2), task(1002, 240), task(1009, 2)]),
            ],
        }),
        game.packet(6601, { group_infos: [group(2, [task(1002, 240), task(2, 200, 2)])] }),
        game.packet(6602, { task_infos: [task(1008, 3, 1)] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state: s, at } = captureState({ tables, game, capture, openId: 'active-imported', now })
    assert.equal(at, now)
    const today = initialActiveSnapshot(tables, s, now)
    const read = (snapshot, id) => snapshot.group_infos.flatMap((g) => g.task_infos).find((v) => v.task_id === id)
    assert.deepEqual(read(today, 1), task(1, 1, 2))
    assert.deepEqual(today.group_infos[0].reward_ids, [1])
    assert.deepEqual(read(today, 2), task(2, 40))
    assert.deepEqual(read(today, 1001), task(1001, 2))
    assert.deepEqual(read(today, 1002), task(1002, 240))
    assert.deepEqual(read(today, 1009), task(1009, 2))
    assert.deepEqual(read(today, 1008), task(1008, 3, 1))
    assert.equal(s.dailyActive.eliteDefeatsOrCaptures, undefined)
    assert.deepEqual(initialActiveSnapshot(tables, s, now), today)
    const tomorrow = initialActiveSnapshot(tables, s, now + 86400)
    assert.deepEqual(read(tomorrow, 1001), task(1001, 3))
    assert.deepEqual(read(tomorrow, 2), task(2, 0))
    assert.deepEqual(tomorrow.group_infos[0].reward_ids, [])
    recordActiveProgress(tables, s, 15014, 1, now + 86400)
    assert.deepEqual(read(initialActiveSnapshot(tables, s, now + 86400), 1009), task(1009, 3, 1))
    assert.equal(s.dailyActive.eliteDefeatsOrCaptures, 1)
    const next = initialActiveSnapshot(tables, s, 1797796800)
    assert.deepEqual(read(next, 1001), task(1001, 1))
    assert.deepEqual(read(next, 1002), task(1002, 0))
    assert.deepEqual(read(next, 1009), task(1009, 0))
})
