import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { fixture } from './cult-archive-fixture.js'

test('cult9505 preserves real loading/start, elapsed time, waves and victory when the current client reconnects', () => {
    const name = 'cult-reconnect-info-current',
        f = permanentFixture(name)
    let nowMs = 1800000000000
    f.game.clock = () => Math.floor(nowMs / 1000)
    f.game.arenaClockMs = () => nowMs
    const info = (packets) => f.decode(packets, 'CSProtoCampaignInfoSync'),
        reconnect = () => {
            const next = {},
                p = f.protocol.byName.get('CSProtoEnterGame'),
                packets = f.game.dispatch(next, {
                    id: p.id,
                    seq: 1,
                    payload: f.protocol.encode(p.req, { open_id: name, reconnect: true }),
                })
            Object.assign(f.session, next)
            return packets
        }
    try {
        f.unlock()
        f.start()
        f.atTrial(1)
        const initialPackets = f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 }),
            initial = info(initialPackets),
            clock = (packets) => f.decode(packets, 'SCProtoPausableClockSync')
        assert(initialPackets.findIndex((p) => p.id === 9205) < initialPackets.findIndex((p) => p.id === 9505))
        assert.equal(clock(initialPackets).now_ms, String(nowMs), 'fresh campaign mirror replaces stale scene clocks')
        assert.equal(initial.dungeon_instance_id, initial.dungeon_id)
        assert.deepEqual(initial.scene_datas[0].objs, [])
        assert.deepEqual(initial.scene_datas[0].win_values, [])
        assert.equal(initial.real_start_time ?? 0, 0, 'scene entry is not the real combat start')
        assert.equal(initial.total_elapse_time, '0')
        nowMs += 3000
        f.call('GamePause', { operate: true, game_time: String(nowMs) })
        nowMs += 4000
        const preludeResume = clock(f.call('GamePause', { operate: false, game_time: String(nowMs) }))
        assert.equal(preludeResume.total_paused_ms, '4000')
        nowMs += 2000
        const loading = info(f.call('MultiCampaignPlayerLoaded'))
        assert.equal(loading.real_start_time, 0)
        assert.equal(loading.waves, 0)
        const loaded = info(f.call('StartDungeonClientOk'))
        assert.equal(f.state().cultTrial.real_start_time, Math.floor(nowMs / 1000))
        assert.equal(
            loaded.real_start_time,
            Math.floor(nowMs / 1000) - 4,
            'wire start uses the campaign domain, stored start remains real time',
        )
        assert.equal(loaded.waves, 1)
        assert.deepEqual(loaded.scene_datas[0].win_values, [0])
        assert.equal(loaded.scene_datas[0].scene_status, 0)
        assert.equal(loaded.total_elapse_time, '0')
        nowMs += 12000
        const pauseBefore = f.state(),
            pauseSQL = f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
            encode = f.protocol.encode
        try {
            f.protocol.encode = function (type, ...args) {
                if (type === f.protocol.byId.get(9205).rsp) throw Error('cult-clock-codec')
                return encode.call(this, type, ...args)
            }
            assert.throws(() => f.call('GamePause', { operate: true, game_time: String(nowMs) }), /cult-clock-codec/)
            assert.deepEqual(f.state(), pauseBefore)
            assert.deepEqual(
                f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
                pauseSQL,
            )
        } finally {
            f.protocol.encode = encode
        }
        const paused = clock(f.call('GamePause', { operate: true, game_time: String(nowMs) }))
        assert.equal(paused.paused, true)
        nowMs += 5000
        const before = f.state(),
            reconnected = reconnect(),
            restored = info(reconnected)
        assert.equal(clock(reconnected).paused, true)
        assert.equal(clock(reconnected).now_ms, paused.now_ms)
        assert.equal(restored.status, 2)
        assert.equal(restored.real_start_time, loaded.real_start_time)
        assert.equal(restored.waves, 1)
        assert.equal(restored.total_elapse_time, '12', 'native reconnect subtracts elapsed seconds from its limit')
        assert.deepEqual(f.state().combat.entities, before.combat.entities)
        const resumed = clock(f.call('GamePause', { operate: false, game_time: String(nowMs) }))
        assert.equal(resumed.total_paused_ms, '9000')
        assert.equal(resumed.now_ms, paused.now_ms)
        const readyAgain = info(f.call('MultiCampaignPlayerLoaded'))
        assert.equal(readyAgain.real_start_time, loaded.real_start_time)
        assert.equal(readyAgain.total_elapse_time, '12')
        for (let batch = 0; !f.state().cultTrial.battle_complete && batch < 32; batch++) f.kill()
        const completedState = f.state(),
            completed = completedState.cultTrial
        assert(completed.battle_complete && completed.status === 3)
        nowMs += 100000
        const wonPackets = reconnect(),
            won = info(wonPackets)
        assert.equal(clock(wonPackets).paused, true)
        assert.equal(won.status, 3, 'reconnect does not turn a won result back into START')
        assert.equal(won.star, completed.star_mask)
        assert.equal(won.waves, completed.current_wave)
        assert.equal(won.scene_datas[0].scene_status, 1)
        assert.deepEqual(won.scene_datas[0].win_values, [completed.completed_waves])
        assert.deepEqual(won.scene_datas[0].objs, [])
        assert.deepEqual(won.win_values, [])
        assert.deepEqual(won.star_values, [])
        assert.deepEqual(won.lose_values, [])
        assert.equal(won.end_time, loaded.real_start_time + 12)
        assert.equal(won.total_elapse_time, '12', 'completed elapsed time does not grow while disconnected')
        const after = f.state()
        assert.equal(after.cultTrial.real_start_time, completed.real_start_time)
        assert.equal(after.cultTrial.end_time, completed.end_time)
        assert.deepEqual(
            after.combat.entities,
            completedState.combat.entities,
            'reconnect does not recreate defeated actors',
        )
    } finally {
        f.store.close()
    }
})

test('cult306 countdown and server deadline exclude an observed pause instead of expiring an active archive', () => {
    const f = fixture('cult-archive-pause-current')
    let nowMs = 1800000000000
    f.game.clock = () => Math.floor(nowMs / 1000)
    f.game.arenaClockMs = () => nowMs
    try {
        f.start()
        f.complete() // Trusted completed-save qualification; no full previous cycles.
        f.call('ArchiveGrowupData', { activity_id: 60001, starting_id: 101, archive_id: 1 })
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 306, archive_id: 1 })
        f.call('MultiCampaignPlayerLoaded')
        f.call('WorldObjInteract', {
            objs: [
                { obj: { obj_id: 3, complete: true, state_data: { step: 0 } }, interact_type: 0, interact_id: 4012 },
            ],
        })
        f.call('StartDungeonClientOk')
        const run = f.state().cultTrial,
            dungeon = f.tables.find('dungeon', run.dungeon_id),
            limit = Number(dungeon.failCondition.match(/2901#(\d+)/)[1])
        assert(limit > 20)
        nowMs += 20000
        f.call('GamePause', { operate: true, game_time: String(nowMs) })
        nowMs += (limit + 100) * 1000
        const still = f.decode(f.call('MultiCampaignPlayerLoaded'), 'CSProtoCampaignInfoSync')
        assert.equal(still.status, 2)
        assert.equal(still.total_elapse_time, '20')
        assert.equal(f.state().cultTrial.battle_complete, undefined)
        f.call('GamePause', { operate: false, game_time: String(nowMs) })
        nowMs += (limit - 20) * 1000
        const timed = f.decode(f.call('MultiCampaignPlayerLoaded'), 'CSProtoCampaignInfoSync')
        assert.equal(timed.status, 4)
        assert.equal(timed.total_elapse_time, String(limit))
        assert.equal(timed.end_time - timed.real_start_time, limit)
        assert.equal(f.state().cultTrial.battle_score, 0)
        assert.equal(timed.score, Number(run.archive.final_score))
        assert.deepEqual(timed.scene_datas[0].win_values, [0])
        assert.equal(timed.scene_datas[0].scene_status, 0)
        assert(
            Object.values(f.state().combat.entities)
                .filter((e) => e.object_id)
                .every((e) => e.hp > 0),
            'timeout never fabricates monster deaths',
        )
    } finally {
        f.store.close()
    }
})
