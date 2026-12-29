import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'

test('9512 isolates invalid scene rows without granting crisis stars or dropping other weekly wins', (t) => {
    const f = petModelFixture('solo-history-isolation')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const win = (stage_id, dungeon_id, dungeon_scene_id) => ({
        stage_id,
        dungeon_id,
        dungeon_scene_id,
        status: 4,
        star: 7,
        start_time: '1795975086582',
        end_time: '1795975175437',
        clearance_time: '73494',
    })
    const frames = f.entryPackets.filter((p) => ![9512, 11600].includes(p.id))
    frames.push(
        game.packet(9512, {
            camp: [
                win(101, 35750, 620),
                win(102, 35751, 6904),
                win(10201, 3001, 6904),
                win(10102, 3030, 630),
                win(10203, 31270, 99999),
            ],
        }),
        game.packet(11600, { infos: [{ material_id: 10203, material_star: 3, success_count: 2 }] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state, skipped } = captureState({ tables, game, capture, openId: 'import-stage-scene', now: game.clock() })
    assert.deepEqual(Object.keys(state.weeklyDungeonRecords), ['102'])
    assert.equal(state.weeklyDungeonRecords[102].capturedTime.elapsed, 73494)
    assert.deepEqual(Object.keys(state.crisisDungeons.records), ['10102'])
    assert.equal(state.crisisDungeons.records[10102].achieved_mask, 7)
    assert.equal(state.materialDungeonRecords[10203].success_count, 2)
    assert.equal(state.materialDungeonRecords[10203].capturedTime, undefined)
    for (const id of [35750, 3001]) assert(skipped.some((reason) => reason.includes(String(id))))
})
