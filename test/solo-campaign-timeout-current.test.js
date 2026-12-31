import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { repeatClearFixture } from './repeat-clear-fixture.js'
import { qualifyCurrentCombatWorld, fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { currentMapFormation } from '../src/current-map-member.js'
import { heroModules, heroBattleLimits } from '../src/battle.js'

test('9002 accumulates confirmed pauses only after the solo reward chest opened', () => {
    const f = materialServerFixture('solo-box-clock', { layoutVersion: 5 })
    try {
        f.begin(30101)
        f.win()
        const finish = f.run().chest_ready_time
        for (const [i, ms] of [3181, 900].entries()) {
            f.call('GamePause', { operate: true, game_time: String(i * 2 + 1) })
            f.advanceMs(ms)
            const resume = f.call('GamePause', { operate: false, game_time: String(i * 2 + 2) })
            const box = f.reply('StaminaBoxSync', resume).boxes[0]
            assert.equal(box.total_pause_time, 3 + i)
            assert.equal(box.finish_time, finish)
        }
        assert.equal(f.run().chest_paused_ms, 4081)
        assert.equal(f.run().campaign_paused_ms ?? 0, 0)
    } finally {
        f.close()
    }
})

test('9002 and 9974 keep the final partial second alive during a pause and stop counting on claim', () => {
    const f = materialServerFixture('solo-pause-boundary', { layoutVersion: 5 })
    try {
        f.begin(30101)
        f.win()
        const chest = f.chest(),
            finish = f.run().chest_ready_time
        const deadline = (finish + chest.time) * 1000
        f.advanceMs(deadline - 100 - f.game.arenaTime(0))
        f.call('GamePause', { operate: true, game_time: String(deadline - 100) })
        f.advanceMs(4100)
        assert(!f.tick().some((p) => p.id === 9002), 'do not expire an open pause on the original deadline')
        assert(f.state().worldObjects[f.run().map_id + ':' + chest.worldmapid].active)
        const reload = () => f.reply('StaminaBoxSync', f.call('MultiCampaignPlayerLoadFinish')).boxes[0]
        const active = reload()
        assert.equal(active.finish_time, finish)
        assert.equal(active.total_pause_time, 5)
        assert.equal(f.run().chest_paused_ms, undefined)
        const paid = f.call('StaminaBoxGet', { box_id: chest.id, times: 1 })
        const closed = f.reply('StaminaBoxSync', paid).boxes[0]
        assert.equal(closed.finish_time, 0)
        assert.equal(closed.box_count, 1)
        assert.equal(f.run().chest_paused_ms, 4100)
        assert.equal(f.run().chest_pause_at_ms, undefined)
        assert.equal(closed.total_pause_time, 4)
        f.advanceMs(5000)
        assert.deepEqual(reload(), closed)
    } finally {
        f.close()
    }
})

test('9511 restores the wiped solo team at the dungeon rate and preserves SP across login', () => {
    const f = materialServerFixture('solo-wipe-leave', { layoutVersion: 5 })
    try {
        f.begin(30101)
        f.advance()
        const run = f.run(),
            hero = currentMapFormation(f.state()).heroes[0]
        const enemy = f.living(
            f.catalog.stages(run.entrust_id, 'material').find((s) => s.index === run.stage_index).row.id,
        )[0]
        const vital = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid)
        f.call('BattleInfoReduce', {
            base_time: String(run.battle_start_time * 1000 + 3000),
            uint64_dic: [enemy.uuid, hero.guid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -99999 } }],
        })
        assert.equal(vital().hp, 0)
        const sp = vital().sp
        f.call('MultiCampaignQuit')
        assert.equal(vital().hp, heroBattleLimits(heroModules(f.tables, f.state(), hero)).hp)
        assert.equal(vital().sp, sp)
        assert.equal(vital().alive_state, 0)
        f.login()
        assert(vital().hp > 0)
    } finally {
        f.close()
    }
})

test('3009 keeps victory when the final wave and last deployed hero die in the same accepted report', () => {
    const f = materialServerFixture('solo-same-report', { layoutVersion: 5 })
    try {
        f.begin(30101)
        const stages = f.catalog.stages(30101, 'material'),
            last = stages.findLast((s) => s.type === 50)
        for (let i = 0; i < stages.length && f.run().stage_index !== last.index; i++) f.advance()
        const enemies = f.living(last.row.id),
            hero = currentMapFormation(f.state()).heroes[0]
        assert(enemies.length)
        f.call('BattleInfoReduce', {
            base_time: String(f.run().battle_start_time * 1000 + 5000),
            uint64_dic: [hero.guid, ...enemies.map((x) => x.uuid)],
            battle_info: [
                ...enemies.map((x, i) => ({ hurt_info: { from_id: '1', tar_id: String(i + 2), hp_change: -x.hp } })),
                { hurt_info: { from_id: '2', tar_id: '1', hp_change: -99999 } },
            ],
        })
        assert.equal(f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid).hp, 0)
        assert.equal(f.run().status, 3)
        assert(f.run().battle_complete)
        const vital = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === hero.guid)
        const sp = vital().sp
        const settled = structuredClone(f.state().materialDungeonRecords)
        f.call('MultiCampaignQuit')
        assert.equal(vital().hp, heroBattleLimits(heroModules(f.tables, f.state(), hero)).hp)
        assert.equal(vital().alive_state, 0)
        assert.equal(vital().sp, sp)
        assert.deepEqual(f.state().materialDungeonRecords, settled)
        f.login()
        assert(vital().hp > 0)
    } finally {
        f.close()
    }
})

test('3009 settles only terminal solo formation deaths and allows a clean restart after reconnect', () => {
    const f = materialServerFixture('solo-formation-wipe', { layoutVersion: 5 })
    const encode = f.protocol.encode
    try {
        f.begin(30101)
        f.advance()
        const run = f.run()
        const stage = f.catalog.stages(run.entrust_id, 'material').find((s) => s.index === run.stage_index)
        const enemy = f.living(stage.row.id)[0]
        const { heroes } = currentMapFormation(f.state())
        assert.equal(heroes.length, 1)
        const id = heroes[0].guid
        const vital = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === id)
        const report = (elapsed, heal = false) =>
            f.call('BattleInfoReduce', {
                base_time: String(run.battle_start_time * 1000 + elapsed),
                uint64_dic: [enemy.uuid, id],
                battle_info: [
                    { hurt_info: { from_id: '1', tar_id: '2', hp_change: -99999 } },
                    ...(heal ? [{ hurt_info: { from_id: '2', tar_id: '2', hp_change: 1 } }] : []),
                ],
            })
        f.advanceMs(1000)
        report(1000, true)
        assert.equal(vital().hp, 1)
        assert.equal(f.run().status, 2)
        f.advanceMs(2000)
        const baseline = f.state(),
            stamina = f.stamina()
        f.protocol.encode = function (type, data, ...rest) {
            if (type === f.protocol.byId.get(9513).rsp && data.status === 5) throw Error('wipe-codec')
            return encode.call(this, type, data, ...rest)
        }
        assert.throws(() => report(3000), /wipe-codec/)
        f.protocol.encode = encode
        assert.deepEqual(f.state(), baseline)
        const out = report(3000)
        assert.equal(vital().hp, 0)
        assert.equal(f.run().status, 4)
        const sync = f.reply('CurMultiCampaignInfoSync', out)
        assert.equal(sync.status, 5)
        assert.equal(sync.clearance_time, '3000')
        const notify = out.findIndex((p) => p.id === 10706)
        assert(notify >= 0 && notify < out.findIndex((p) => p.id === 9513))
        assert.equal(f.stamina(), stamina)
        assert(!f.run().battle_complete && !f.run().chest_claimed)
        assert(!f.state().materialDungeonRecords[30101])
        assert(!report(3000).some((p) => p.id === 9513))
        f.login()
        assert.equal(f.run().status, 4)
        f.call('MultiCampaignRestart')
        assert.notEqual(f.run().instance_id, run.instance_id)
        assert.equal(f.run().status, 2)
        assert(!f.run().battle_start_time)
        assert(vital().hp > 0)
    } finally {
        f.protocol.encode = encode
        f.close()
    }
})

test('repeat timeout beats a final hit at the deadline and persists without a victory or chest', () => {
    const f = repeatClearFixture('repeat-timeout', ':memory:', {
        storeOptions: { layoutVersion: 5 },
        currentReportClock: true,
    })
    try {
        f.edit((s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            fundCurrentCombatActors(f.tables, s)
            s.player.basic_info.lv = 80
            s.taskRecords.push({ task_id: 108016, count: 1, time: 1 })
        })
        f.login()
        const last = f.readyLast(10101)
        const attempt = f.run()
        const enemies = structuredClone(f.state().combat.entities)
        f.time(attempt.battle_start_time + 360)
        const late = f.kill(last)
        assert.equal(f.run().status, 4)
        const summary = f.protocol.decode(f.protocol.byId.get(9505).rsp, late.find((p) => p.id === 9505).payload)
        assert.equal(summary.status, 4)
        assert.equal(Number(summary.total_elapse_time), 360)
        assert.deepEqual(f.state().combat.entities, enemies)
        assert.ok(!f.run().battle_complete)
        assert.equal(f.state().repeatEvent?.levels?.['10001:10101'], undefined)
        assert.ok(!late.some((p) => [10706, 10508, 9518].includes(p.id)))
        assert.ok(!f.kill(last).some((p) => [9505, 10706].includes(p.id)))
        const login = f.login()
        assert.equal(
            f.protocol.decode(f.protocol.byId.get(9505).rsp, login.find((p) => p.id === 9505).payload).status,
            4,
        )
        f.call('StartDungeonClientOk')
        f.call('CampaignRestart')
        assert.equal(f.run().instance_id, attempt.instance_id + 1)
        assert.ok(!f.run().end_time)
    } finally {
        f.close()
    }
})

test('9513 and the material star ledger keep receipt milliseconds across a 90 second cutoff', () => {
    const f = materialServerFixture('material-ms-clear', { layoutVersion: 5 })
    try {
        f.begin(30101)
        f.advanceMs(754)
        const start = f.game.arenaTime(0)
        f.advance()
        const stages = f.catalog.stages(30101, 'material')
        const last = stages.findLast((s) => s.type === 50)
        for (let i = 0; i < stages.length && f.run().stage_index !== last.index; i++) f.advance()
        // The fixture sends the damage report two milliseconds after advance.
        f.advanceMs(start + 90001 - f.game.arenaTime(0) - 2)
        const result = f.reply('CurMultiCampaignInfoSync', f.advance())
        assert.equal(result.start_time, String(start))
        assert.equal(result.end_time, String(start + 90001))
        assert.equal(result.clearance_time, '90001')
        assert.equal(result.star, 3)
        assert.equal(f.state().materialDungeonRecords[30101].material_star, 3)
        f.advanceMs(1406)
        const restored = f.reply('CurMultiCampaignInfoSync', f.login())
        assert.equal(restored.clearance_time, '90001')
        assert.equal(restored.star, 3)
    } finally {
        f.close()
    }
})

test('solo material timeout excludes pause, rolls back a failed 9513 and stops once on an idle tick', () => {
    const f = materialServerFixture('material-idle-timeout', { layoutVersion: 5 })
    try {
        f.begin(30101)
        const stamina = f.stamina()
        f.advanceMs(370754)
        f.tick()
        assert.equal(f.run().status, 2, 'loading the marker does not start the timer')
        f.advance()
        const start = f.game.arenaTime(0)
        assert.equal(f.run().battle_start_ms, start)
        const pause = (operate) =>
            f.call('GamePause', { operate, game_time: String(start + (operate ? 1000 : 401500)) })
        f.advanceMs(1000)
        pause(true)
        f.advanceMs(400500)
        f.tick()
        assert.equal(f.run().status, 2)
        pause(false)
        f.advanceMs(358999)
        f.tick()
        assert.equal(f.run().status, 2)
        f.advanceMs(1)
        const before = structuredClone(f.state())
        const encode = f.protocol.encode.bind(f.protocol)
        try {
            f.protocol.encode = (type, value, ...args) => {
                if (type === f.protocol.byId.get(9513).rsp && value.status === 5) throw Error('failed timeout encode')
                return encode(type, value, ...args)
            }
            assert.throws(() => f.tick(), /failed timeout encode/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        f.advanceMs(2750)
        const failure = f.tick()
        const sync = f.reply('CurMultiCampaignInfoSync', failure)
        assert.equal(sync.status, 5)
        assert.equal(sync.start_time, String(start))
        assert.equal(sync.clearance_time, '360000')
        assert.equal(BigInt(sync.end_time) - BigInt(sync.start_time), 360000n)
        assert.equal(f.run().status, 4)
        assert.equal(f.stamina(), stamina)
        assert.ok(!f.state().materialDungeonRecords[30101])
        assert.ok(!f.tick().some((p) => p.id === 9513))
        f.call('MultiCampaignPlayerLoadFinish')
        f.call('MultiCampaignRestart')
        assert.equal(f.run().status, 2)
        assert.ok(!f.run().end_time)
        f.win()
        f.advanceMs(370000)
        f.tick()
        assert.equal(f.run().status, 3)
    } finally {
        f.close()
    }
})
