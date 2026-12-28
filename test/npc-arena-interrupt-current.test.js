import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('11103 stops the returned caster once and the surviving attacker only when its last opponent dies', () => {
    const f = npcArenaFixture('npc-interrupt', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('ControlMapAI', { control_type: 1, status: 1 })
        const run = () => f.state().combat.npcDuel
        const actors = Object.values(run().actors)
        const first = (camp) => actors.find((a) => a.camp === camp && run().in_fight[a.uuid])
        const self = first(1),
            enemy = first(2),
            next = actors.find((a) => a.camp === 2 && a !== enemy)
        f.advance(31000)
        f.store.transact(f.session.id, 0, (s) => {
            const r = s.combat.npcDuel
            for (const entry of Object.values(r.in_fight)) entry.move.pos = { ...r.positions.selfSummon.pos }
        })
        const starts = f.decode(f.tick(), 'SCProtoSkillStartSync')
        assert.equal(starts.length, 2)
        const enemyCast = starts.find((s) => s.unit_id === enemy.uuid)
        const ownCast = starts.find((s) => s.unit_id === self.uuid)
        const replace = (pet, back) =>
            f.call('PVEEnemySummonReq', {
                pet_guid: pet.uuid,
                replace_kibo_guid: back,
                pos: run().positions.enemySummon.pos,
                angle: 0,
            })
        const stops = (p) => f.decode(p, 'CSProtoSkillStopSync')
        const swapped = replace(next, enemy.uuid)
        assert.deepEqual(
            stops(swapped).map((s) => s.unit_id),
            [enemy.uuid],
        )
        assert.equal(stops(swapped)[0].skill_id, enemyCast.skill.skill_id)
        assert(!run().arena_casts[self.uuid].ended)
        f.advance(1200)
        replace(enemy, '0')
        assert(run().in_fight[enemy.uuid])
        const hit = (a, index) =>
            f.call('BattleInfoReduce', {
                base_time: String(f.nowMs),
                uint64_dic: [self.uuid, a.uuid],
                battle_info: [{ hurt_info: { from_id: '1', tar_id: '2', hp_change: -a.max_hp, dmg_inc_id: index } }],
            })
        assert.equal(stops(hit(enemy, 101)).length, 0)
        assert(!run().arena_casts[self.uuid].ended)
        const wiped = hit(next, 102)
        assert.deepEqual(
            stops(wiped).map((s) => [s.unit_id, s.skill_id]),
            [[self.uuid, ownCast.skill.skill_id]],
        )
        assert(wiped.findIndex((p) => p.id === 11103) > wiped.findIndex((p) => p.id === 10706))
        assert(run().arena_casts[self.uuid].ended)
        assert.equal(stops(hit(next, 102)).length, 0)
        assert.equal(stops(f.call('KiboDuelSurrender')).length, 0)
    } finally {
        f.close()
    }
})
