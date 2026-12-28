import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaControlState } from '../src/npc-kibo-controls.js'
import { ARENA_TIMER_MS } from '../src/npc-kibo-time.js'

test('current control reports subtract paused elapsed time and overlapping UIDs expire independently', () => {
    const f = npc501Fixture('npc-control-paused-time-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const run = () => f.state().combat.npcDuel,
            self = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid]),
            target = Object.values(run().actors).find((a) => a.camp === 2 && run().in_fight[a.uuid]),
            start = f.nowMs,
            first = '9007199254743991',
            second = '9007199254743992',
            control = () => arenaControlState({ state: f.state(), tables: f.tables, now: f.nowMs / 1000 }, target.uuid),
            add = (uid, begin, duration, pause) =>
                f.call('BattleInfoReduce', {
                    base_time: String(f.nowMs),
                    uint64_dic: [self.uuid, target.uuid, uid, '500026065'],
                    battle_info: [
                        {
                            element_info: {
                                op: 1,
                                tar_id: '2',
                                uniqueId: '3',
                                buff: {
                                    cfg_id: 4,
                                    layer: 1,
                                    attacker_id: '1',
                                    begin_time: String(f.nowMs - begin),
                                    total_time: String(duration),
                                    pause_time: String(pause),
                                },
                            },
                        },
                    ],
                })
        // Current receiver: abs((now - begin)/1000 - pauseTime/1000).
        // Five seconds total, three wall seconds old, two seconds paused:
        // one second elapsed and four seconds remaining at initial receipt.
        add(first, start - 3000, 5000, 2000)
        assert.equal(control().can_skill, false)
        assert.equal(run().controls[first].begin_ms, String(start - 3000))
        f.advance(2500)
        f.tick()
        assert.equal(control().can_skill, false, 'the original control still has1500ms remaining')
        assert(run().controls[first])
        assert.equal(run().controls[first].expires_ms, String(start + 4000))
        add(first, start - 3000, 5000, 2000)
        assert.equal(run().controls[first].expires_ms, String(start + 4000), 'duplicate report cannot restart duration')
        add(second, f.nowMs, 1000, 0)
        f.advance(1100)
        f.tick()
        assert.equal(run().controls[second], undefined)
        assert(run().controls[first])
        assert.equal(control().can_skill, false)
        f.advance(start + 4000 - f.nowMs + ARENA_TIMER_MS + 1)
        f.tick()
        assert.equal(run().controls[first], undefined)
        assert.equal(control().can_skill, true)
        f.call('MultiCampaignQuit')
        assert.equal(f.state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
