import test from 'node:test'
import assert from 'node:assert/strict'
import { npc501Fixture } from './npc-arena-501-fixture.js'
import { arenaTiming } from '../src/npc-kibo-clock.js'
import { ARENA_TIMER_MS } from '../src/npc-kibo-time.js'

test('current trainer replaces a live card at the native float35 percent boundary after accepted damage', () => {
    const f = npc501Fixture('npc-trainer-replacement-current')
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const timing = arenaTiming(f.tables, f.duel.id),
            intervalMs = timing.schedule[0].interval * 1000,
            state = () => f.state(),
            run = () => state().combat.npcDuel,
            activeEnemies = () => Object.values(run().actors).filter((a) => a.camp === 2 && run().in_fight[a.uuid])
        // Fill the current table's actual field limit through the existing
        // accepted guide sender, using naturally recovered action points.
        while (activeEnemies().length < f.duel.KiboNumber) {
            const next = Object.values(run().actors).find((a) => a.camp === 2 && !run().in_fight[a.uuid])
            assert(next)
            f.advance(intervalMs)
            f.tick()
            f.call('PVEEnemySummonReq', {
                pet_guid: next.uuid,
                pos: run().positions.enemySummon.pos,
                angle: next.angle,
            })
            assert(run().in_fight[next.uuid])
        }
        f.advance(intervalMs * 3)
        f.tick()
        assert.equal(run().energy[2].points, timing.max)
        const victim = activeEnemies()[0],
            healthy = activeEnemies()
                .slice(1)
                .map((a) => a.uuid),
            source = Object.values(run().actors).find((a) => a.camp === 1 && run().in_fight[a.uuid])
        // Explicit private numerical checkpoint, not official NPC statistics.
        // This single boundary distinguishes both float32 conversion and <=:
        // the double ratio is above .35, native float ratio equals float(.35).
        const maxHp = 100_000_000,
            hp = 35_000_001
        f.store.transact(f.session.id, 0, (saved) => {
            saved.combat.npcDuel.actors[victim.uuid].max_hp = maxHp
            saved.combat.npcDuel.actors[victim.uuid].base_properties[5] = { base: maxHp, extra: 0, percent: 0 }
            saved.combat.entities[victim.uuid].max_hp = maxHp
            saved.combat.entities[victim.uuid].hp = maxHp
        })
        assert(hp / maxHp > 0.35)
        assert.equal(Math.fround(Math.fround(hp) / Math.fround(maxHp)), Math.fround(0.35))
        f.call('BattleInfoReduce', {
            uint64_dic: [source.uuid, victim.uuid],
            battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: hp - maxHp } }],
        })
        assert.equal(state().combat.entities[victim.uuid].hp, hp)
        assert(run().in_fight[victim.uuid], 'trainer remains paused while damage is accepted')
        const packets = f.call('ControlMapAI', { control_type: 1, status: 2 })
        f.advance(Math.max(0, (run().ai_next_at ?? f.nowMs) - f.nowMs) + ARENA_TIMER_MS + 1)
        packets.push(...f.tick())
        assert.equal(run().in_fight[victim.uuid], undefined)
        assert.equal(state().combat.entities[victim.uuid].hp, hp, 'recall must not kill or heal the old card')
        assert.equal(activeEnemies().length, f.duel.KiboNumber)
        assert(
            healthy.every((id) => run().in_fight[id]),
            'healthy cards stay deployed',
        )
        assert.equal(f.decode(packets, 'SCProtoKiboDuelPlaySummonActionStart').length, 1)
        f.call('MultiCampaignQuit')
        assert.equal(state().multiCampaign, undefined)
    } finally {
        f.close()
    }
})
