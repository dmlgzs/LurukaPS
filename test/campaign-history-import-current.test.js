import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { readCapture } from '../src/capture-file.js'
import { captureState } from '../src/capture-import.js'
import { officialCapture } from './helpers/official-capture.js'
import { materialDungeonSnapshot, materialDungeonUnlocked, materialCampaignSnapshot } from '../src/material-dungeons.js'
import { materialClearFacts } from '../src/material-clear-progress.js'

test('11600 keeps zero counts separate from star gates and isolates invalid capture rows before 9512', (t) => {
    const f = petModelFixture('material-history-isolation')
    t.after(() => f.store.close())
    const { game, protocol, tables } = f
    const frames = f.entryPackets.filter((p) => ![9512, 11600].includes(p.id))
    frames.push(
        game.packet(11600, {
            infos: [
                { material_id: 10201, material_star: 8, success_count: 1 },
                { material_id: 10202, material_star: 3, success_count: 4 },
                { material_id: 10203, material_star: 3, success_count: 2, success_time: '1798722048' },
            ],
        }),
        game.packet(11600, { infos: [{ material_id: 10202, material_star: 0, success_count: 0 }] }),
    )
    const capture = readCapture(protocol, officialCapture(protocol, frames).join('\n'))
    const { state, skipped } = captureState({
        tables,
        game,
        capture,
        openId: 'material-history-copy',
        now: game.clock(),
    })
    assert(skipped.some((s) => s.includes('10201')))
    assert(!materialDungeonUnlocked('13112#10201#1', state))
    assert(materialDungeonUnlocked('13112#10202#1', state))
    assert(!materialDungeonUnlocked('13112#10202#2', state))
    assert.deepEqual(
        materialClearFacts(tables, state).map((r) => [r.id, r.diff, r.count]),
        [
            [10202, 2, 0],
            [10203, 3, 2],
        ],
    )
    assert.deepEqual(
        materialCampaignSnapshot(tables, state).map((r) => r.stage_id),
        [10203],
    )
    const info = materialDungeonSnapshot(state).infos.find((x) => x.material_id === 10203)
    assert.deepEqual(info, {
        material_id: 10203,
        material_star: 3,
        difficulty_id: 0,
        success_time: '0',
        success_count: 2,
    })
    assert.equal(state.materialDungeonRecords[10203].success_time, '1798722048')
})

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
