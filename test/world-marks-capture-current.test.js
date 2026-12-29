import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { officialCapture } from './helpers/official-capture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { copyPlayerState } from '../src/player-copy.js'

test('9126 replays updates and deletions in login order and restores only live tracing on the copied account', (t) => {
    const f = petModelFixture('world-mark-source')
    t.after(() => f.store.close())
    const { protocol, game, tables } = f
    const name = 'CSProtoWorldMapMarkListSync'
    const packet = (data) => ({ id: 9126, payload: protocol.encode(protocol.byId.get(9126).rsp, data) })
    const pin = { guid: 7, map_id: 100000, mark_id: 2, notes: 'old', pos_y: 0 }
    const other = { ...pin, guid: 14 }
    const discovery = { map_id: 100, obj_id: 6101566 }
    const frames = [
        ...f.entryPackets.filter((p) => p.id !== 9126),
        packet({ marks: [pin, other], trace: 14, collect_ids: [1001], objs: [discovery] }),
        packet({
            marks: [
                { ...pin, notes: 'new', pos_y: 31 },
                { ...other, notes: 'removed' },
            ],
            del_mark_list: [14],
            trace: 7,
            collect_ids: [1001, 1002],
            objs: [discovery],
        }),
        packet({ marks: [], trace: 0 }),
    ]
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    assert.equal(capture.login.filter((r) => r.name === name).length, 3)
    const openId = 'world-mark-copy'
    const { uid, state } = captureState({ tables, game, capture, openId, now: 1800000000 })
    assert.equal(state.worldMarks.length, 1)
    assert.equal(state.worldMarks[0].notes, 'new')
    assert.equal(state.worldMarks[0].pos_y, 31)
    assert.deepEqual(state.worldCollectedIds, [1001, 1002])
    assert.deepEqual(state.worldDiscoveredObjects, [discovery])
    assert.equal(state.worldMarkNextGuid, 15)
    f.store.login(openId, (id) => copyPlayerState(protocol, state, uid, id))
    const peer = {}
    const read = (frames, id) => protocol.decode(protocol.byId.get(id).rsp, frames.find((p) => p.id === id).payload)
    const login = read(f.call('EnterGame', { open_id: openId }, peer), 9126)
    assert.equal(login.trace, 7)
    assert.deepEqual(
        login.marks.map((row) => row.guid),
        [7],
    )
    const created = read(f.call('WorldMapMarkAdd', { map_id: 100000, mark_id: 1, notes: 'copy' }, peer), 9127)
    assert.equal(created.guid, 15)
})
