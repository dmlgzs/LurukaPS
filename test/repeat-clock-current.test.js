import test from 'node:test'
import assert from 'node:assert/strict'
import { repeatClearFixture } from './repeat-clear-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { sceneModePayload } from '../src/scene-mode.js'

test('repeat 10502 and 10786 keep the campaign clock and 240 second star on the same timeline', () => {
    const f = repeatClearFixture('repeat-clock-current', ':memory:', {
        storeOptions: { layoutVersion: 5 },
        currentReportClock: true,
    })
    const read = (packets, id) => {
        const p = packets.findLast((packet) => packet.id === id)
        assert.ok(p, 'missing packet ' + id)
        return f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload)
    }
    const clock = (packets) => read(packets, 9205)
    const pause = (operate) => clock(f.call('GamePause', { operate, game_time: String(f.now() * 1000) }))
    try {
        f.edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.player.basic_info.lv = 80
            s.taskRecords.push({ task_id: 108016, count: 1, time: 1 })
        })
        f.login()
        const entry = f.call('RepeatEventEnterLevelReq', f.request(10101))
        assert.equal(sceneModePayload(f.tables, f.state()).mode, 28)
        assert.equal(clock(entry).name, 'campaign')
        assert.equal(clock(entry).paused, false)
        assert.ok(entry.findIndex((p) => p.id === 9205) < entry.findIndex((p) => p.id === 9505))
        f.call('MultiCampaignPlayerLoadFinish')
        const last = f.catalog
            .stages(f.run().entrust_id, 'repeat')
            .filter((s) => s.type === 50)
            .at(-1)
        for (let i = 0; i < last.index && f.run().stage_index !== last.index; i++) f.advance()
        assert.equal(f.run().stage_index, last.index)
        const start = f.run().battle_start_time
        assert.ok(start)
        f.time(start + 10)
        const stopped = pause(true)
        assert.equal(stopped.paused, true)
        f.time(f.now() + 260)
        const restored = clock(f.login())
        assert.equal(restored.now_ms, stopped.now_ms)
        assert.equal(restored.paused, true)
        const resumed = pause(false)
        assert.equal(resumed.total_paused_ms, '260000')
        assert.equal(resumed.now_ms, stopped.now_ms)
        f.time(start + 260 + 240)
        const won = f.kill(last.row.id)
        assert.ok(f.run().battle_complete)
        assert.equal(f.run().end_time, start + 500)
        assert.equal(clock(won).paused, true)
        assert.equal(clock(won).now_ms, String((start + 240) * 1000))
        const campaign = read(won, 9505)
        assert.equal(Number(campaign.total_elapse_time), 240)
        assert.equal(campaign.star, 7)
        const mode = read(won, 10500).finished_level_data.find((r) => r.level_id === 10101).mode_save_data[0]
        assert.equal(mode.star_count, 7)
        assert.equal(mode.pass_time, 240)
        const again = f.call('RepeatEventReEnterLevelReq', f.request(10101))
        assert.equal(clock(again).total_paused_ms, '0')
        assert.equal(clock(again).paused, false)
    } finally {
        f.close()
    }
})
