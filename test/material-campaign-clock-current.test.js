import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { sceneModePayload } from '../src/scene-mode.js'
import { soloTimeFields } from '../src/solo-dungeon-history.js'
import { addItems } from '../src/inventory.js'

test('11850 retires the old pause before 9205, while reload and retry preserve the current attempt', (t) => {
    const f = materialServerFixture('paused-attempt-restart', { layoutVersion: 5 })
    t.after(() => f.close())
    const clock = (packets) =>
        f.protocol.decode(f.protocol.byId.get(9205).rsp, packets.find((p) => p.id === 9205).payload)
    const pause = () => f.call('GamePause', { operate: true, game_time: String(f.game.arenaTime(0)) })
    f.store.transact(f.state().player.basic_info.id, 0, (s) => addItems(s, [{ itemid: 306000, itemnum: 1 }]))
    f.call('UseItem', { itemid: 306000, num: 1, args: ['0', '0'] })
    const remaining = () => Object.values(f.state().heroFood.issued)[0].remaining
    f.begin(30101)
    f.advance()
    f.advanceMs(2100)
    const frozen = clock(pause())
    assert.equal(frozen.paused, true)
    const stopped = remaining()
    f.advanceMs(5500)
    const old = structuredClone(f.state())
    const encode = f.protocol.encode
    try {
        f.protocol.encode = function (type, ...args) {
            if (type === this.byId.get(9205).rsp) throw Error('fresh-clock-codec')
            return encode.call(this, type, ...args)
        }
        assert.throws(() => f.call('MultiCampaignRestart'), /fresh-clock-codec/)
        assert.deepEqual(f.state(), old)
    } finally {
        f.protocol.encode = encode
    }
    const fresh = clock(f.call('MultiCampaignRestart'))
    assert.equal(fresh.paused, false)
    assert.equal(fresh.total_paused_ms, '0')
    assert.equal(fresh.now_ms, fresh.sync_time_ms)
    assert.ok(!f.state().world.pause?.operate)
    assert.ok(!f.state().heroFoodPause?.paused)
    assert.equal(f.state().heroFood.clock.paused, false)
    assert.equal(remaining(), stopped)
    const attempt = f.run().instance_id
    f.advanceMs(2000)
    f.call('MultiCampaignPlayerLoadFinish')
    assert.equal(remaining(), stopped - 2)
    const stoppedAgain = clock(pause())
    assert.equal(stoppedAgain.paused, true)
    f.call('MultiCampaignRestart')
    assert.equal(f.run().instance_id, attempt)
    assert.equal(f.state().world.pause.operate, true)
    const resumedSession = clock(f.login())
    assert.equal(resumedSession.paused, true)
    assert.equal(resumedSession.now_ms, stoppedAgain.now_ms)
    assert.equal(resumedSession.sync_time_ms, String(f.game.arenaTime(0)))
    assert.equal(f.state().heroFood.clock.paused, true)
    f.advanceMs(10000)
    f.tick()
    assert.equal(remaining(), stopped - 2)
    const unpaused = clock(f.call('GamePause', { operate: false, game_time: String(f.game.arenaTime(0)) }))
    assert.equal(unpaused.paused, false)
    assert.equal(unpaused.total_paused_ms, '0', 'a pause before the marker cannot extend the next battle')
    assert.equal(f.state().heroFood.clock.paused, false)
    assert.equal(remaining(), stopped - 2)
    f.advance()
    f.advanceMs(360000)
    const failed = f.tick()
    assert.equal(f.run().status, 4)
    assert.equal(f.reply('CurMultiCampaignInfoSync', failed).status, 5)
    assert.equal(f.run().battle_complete, undefined)
    pause()
    const returned = clock(f.call('MultiCampaignQuit'))
    assert.equal(returned.paused, false)
    assert.ok(!f.state().world.pause?.operate)
    assert.ok(!f.state().heroFoodPause?.paused)
})

test('solo history compares one victory at a time, then effective milliseconds and never recovery', () => {
    const start = 1800000000000
    const win = (old, mask, ms, fresh = true) =>
        soloTimeFields(
            old,
            {
                kind: 'material',
                battle_start_time: start / 1000,
                battle_start_ms: start,
                end_time: Math.floor((start + ms) / 1000),
                battle_end_ms: start + ms,
            },
            mask,
            fresh,
        )
    const first = win({ material_star: 7 }, 5, 5000)
    const next = win(first, 3, 4999)
    assert.equal(next.bestSoloTime.stars, 2)
    assert.equal(next.bestSoloTime.elapsed, 4999)
    assert.deepEqual(win(next, 6, 5000), next)
    assert.deepEqual(win(next, 7, 2000, false), next)
    const higher = win(next, 7, 7000)
    assert.equal(higher.bestSoloTime.elapsed, 7000)
    assert.deepEqual(win(higher, 5, 2000), higher)
})

// Current BasePlayTimer0602a3f7/409 and PausableClockManager060289bb:
// no campaign mirror reads0; elapsed from an epoch start is clamped to0.
const read = (clock, serverMS) =>
    clock
        ? BigInt(clock.now_ms) +
          (clock.paused ? 0n : serverMS > BigInt(clock.sync_time_ms) ? serverMS - BigInt(clock.sync_time_ms) : 0n)
        : 0n
const elapsed = (clock, start, serverMS) => (read(clock, serverMS) > start ? read(clock, serverMS) - start : 0n)

test('current30101 material entry replaces stale campaign clocks with same-domain9205 before the timer starts and restores it after relogin', async () => {
    const f = materialServerFixture('material-campaign-clock'),
        p = f.protocol
    const clockId = p.byName.get('SCProtoPausableClockSync').id
    const decode = (packet) => p.decode(p.byId.get(packet.id).rsp, packet.payload)
    const clock = (packets) => {
        const packet = packets.find((r) => r.id === clockId)
        return packet && decode(packet)
    }
    const rows = (packets, name) => packets.filter((p) => p.id === f.protocol.byName.get(name).id).map(decode)
    const checkMode = (packets) => {
        const modes = rows(packets, 'CSProtoSceneModeChange')
        assert(modes.length > 0)
        assert(
            modes.every((r) => r.mode === 7),
            'solo materials must not be reclassified by a later mode push',
        )
    }
    try {
        const enter = f.begin(30101),
            anchor = clock(enter)
        checkMode(enter)
        assert.equal(
            sceneModePayload(f.tables, { ...f.state(), sharedTeamRun: {} }).mode,
            8,
            'a genuinely shared material scene retains multiplayer mode',
        )
        assert(
            anchor,
            'admitted current material path must publish its campaign mirror, not leave it missing or borrowed',
        )
        assert.equal(anchor.name, 'campaign')
        assert.equal(anchor.paused, false)
        assert.equal(anchor.now_ms, anchor.sync_time_ms)
        assert(BigInt(anchor.now_ms) > 1000000000000n)
        const info = enter.findIndex(
            (r) => r.id === p.byName.get('CSProtoCurMultiCampaignInfoSync').id && decode(r).status !== 1,
        )
        assert(enter.findIndex((r) => r.id === clockId) < info, 'clock arrives before the current active stage')
        let run = f.run(),
            stage = f.catalog.stages(run.entrust_id, 'material').find((r) => r.index === run.stage_index)
        if (!run.battle_start_time && stage.type === 13) f.interact(stage.row.id)
        run = f.run()
        assert(run.battle_start_time > 0, 'the actual configured marker/loading source starts the battle')
        f.advanceMs(2000)
        const paused = clock(f.call('GamePause', { operate: true, game_time: '1800000002000' }))
        assert.equal(paused.paused, true)
        f.advanceMs(120500)
        const frozen = clock(f.call('MultiCampaignPlayerLoadFinish'))
        assert.equal(frozen.now_ms, paused.now_ms)
        const resumed = clock(f.call('GamePause', { operate: false, game_time: '1800000122500' }))
        assert.equal(resumed.paused, false)
        assert.equal(resumed.now_ms, frozen.now_ms)
        assert.equal(resumed.total_paused_ms, '120500')
        f.advanceMs(1000)
        const loaded = f.call('MultiCampaignPlayerLoadFinish'),
            current = clock(loaded),
            now = BigInt(current.now_ms),
            start = BigInt(run.battle_start_time) * 1000n
        checkMode(loaded)
        assert.equal(elapsed(null, start, now + 1500n), 0n)
        assert.equal(elapsed({ now_ms: '0', sync_time_ms: String(now), paused: true }, start, now + 1500n), 0n)
        assert(
            elapsed(current, start, now + 1500n) > 0n,
            'current clock consumer advances; this is a CIL model, not Unity execution',
        )
        const { materialCampaignClockSnapshot } = await import('../src/material-campaign-clock.js')
        assert.equal(
            materialCampaignClockSnapshot(f.tables, { ...f.state(), sharedTeamRun: {} }, Number(now / 1000n)),
            null,
        )
        assert.equal(
            materialCampaignClockSnapshot(
                f.tables,
                { ...f.state(), world: { ...f.state().world, map_id: 100 } },
                Number(now / 1000n),
            ),
            null,
        )
        const weekly = f.tables.get('dungeon_weekly')[0],
            definition = f.catalog.get(weekly.id, 'weekly'),
            weeklyState = {
                world: { map_id: definition.scene.id },
                entrust: {
                    run: { kind: 'weekly', status: 2, dungeon_id: definition.dungeon.id, map_id: definition.scene.id },
                },
            }
        assert.equal(
            materialCampaignClockSnapshot(f.tables, weeklyState, Number(now / 1000n)).now_ms,
            String(now),
            'same current nonpausing weekly contract is table-checked, not a second gameplay matrix',
        )
        const before = structuredClone(f.state()),
            account = f.state().player.basic_info.id,
            sql = f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(account),
            encode = p.encode
        p.encode = function (type, value) {
            if (type === p.byName.get('SCProtoPausableClockSync').rsp) throw Error('material-clock-codec')
            return encode.call(this, type, value)
        }
        try {
            assert.throws(() => f.call('MultiCampaignRestart'), /material-clock-codec/)
        } finally {
            p.encode = encode
        }
        assert.deepEqual(
            f.state(),
            before,
            'failed clock publishing cannot save a new attempt, revive actors or move scenes',
        )
        assert.deepEqual(f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(account), sql)
        const relogin = f.login(),
            restored = clock(relogin)
        assert.equal(restored.name, 'campaign')
        // Reconnect restores the clock/history first;9602 rebinds the loaded scene mode.
        checkMode(f.call('MultiCampaignPlayerLoadFinish'))
        assert.equal(BigInt(restored.now_ms), BigInt(restored.sync_time_ms) - 120500n)
        assert.equal(f.run().instance_id, run.instance_id)
        f.win()
        const won = f.run()
        assert.equal(
            f.state().materialDungeonRecords[30101].material_star,
            7,
            'a pause longer than90s must not fail the active battle time challenge',
        )
        f.call('GamePause', { operate: true, game_time: '1800000124500' })
        f.advanceMs(5000)
        assert.equal(rows(f.tick(), 'SCProtoObjDisappearNtf').length, 0, 'pause preserves the corpse animation window')
        f.call('GamePause', { operate: false, game_time: '1800000129500' })
        assert.equal(rows(f.tick(), 'SCProtoObjDisappearNtf').length, 0, 'resume keeps the remaining corpse lifetime')
        const retry = f.call('MultiCampaignRestart')
        checkMode(retry)
        const previous = rows(retry, 'CSProtoMultiCampaignInfoSync').at(-1).camp[0]
        assert.equal(previous.star, 7)
        assert.equal(previous.status, 4)
        assert.equal(previous.stage_id, 30101)
        assert.equal(previous.start_time, String(won.battle_start_ms))
        assert.equal(previous.end_time, String(won.battle_end_ms))
        assert.equal(previous.clearance_time, String(won.battle_end_ms - won.battle_start_ms - 120500))
        assert.equal(previous.dungeon_scene_id, f.run().map_id)
        assert(!previous.reward_claimed_num && !previous.dungeon_player_num)
        assert.equal(
            rows(retry, 'CSProtoCurMultiCampaignInfoSync').at(-1).star,
            0,
            'current attempt stars stay separate from the historical best',
        )
        const reconnect = f.login()
        const history = rows(reconnect, 'CSProtoMultiCampaignInfoSync')
            .flatMap((r) => r.camp)
            .filter((r) => r.dungeon_id === f.run().dungeon_id)
        assert.deepEqual(history, [previous], 'the active attempt must not overwrite the history on login')
        assert(
            history.every((r) => r.star === 7),
            'login and active-run sync must preserve material unlock history',
        )
        assert.equal(rows(reconnect, 'CSProtoCurMultiCampaignInfoSync').at(-1).star, 0)
        const quit = f.call('MultiCampaignQuit')
        assert.deepEqual(rows(quit, 'CSProtoMultiCampaignInfoSync').at(-1).camp[0], previous)
        assert.equal(rows(quit, 'CSProtoCurMultiCampaignInfoSync').at(-1).status, 1)
        const outside = f.login()
        // World mode now owns its own 9205. The material clock must retire
        // entirely, with neither a stale frozen mirror nor an extra fallback.
        assert.equal(materialCampaignClockSnapshot(f.tables, f.state(), f.game.clock()), null)
        const mirrors = rows(outside, 'SCProtoPausableClockSync').filter((row) => row.name === 'campaign')
        assert.equal(mirrors.length, 1)
        assert.equal(mirrors[0].paused, false)
        assert.equal(mirrors[0].total_paused_ms, '0')
        assert.equal(mirrors[0].now_ms, String(f.game.arenaTime(0)))
        assert.equal(mirrors[0].sync_time_ms, mirrors[0].now_ms)
        assert.equal(
            rows(outside, 'CSProtoMultiCampaignInfoSync')
                .flatMap((r) => r.camp)
                .find((r) => r.dungeon_id === f.tables.find('dungeon_material', 30101).dungeonId).star,
            7,
        )
    } finally {
        f.close()
    }
})
