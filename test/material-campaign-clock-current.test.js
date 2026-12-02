import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'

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
    try {
        const enter = f.begin(30101),
            anchor = clock(enter)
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
        const loaded = f.call('MultiCampaignPlayerLoadFinish'),
            current = clock(loaded),
            now = BigInt(current.now_ms),
            start = BigInt(run.battle_start_time) * 1000n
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
        assert.equal(restored.now_ms, restored.sync_time_ms)
        assert.equal(f.run().instance_id, run.instance_id)
        f.call('MultiCampaignQuit')
        assert.equal(clock(f.login()), undefined, 'leaving the mode does not install a global default campaign clock')
    } finally {
        f.close()
    }
})
