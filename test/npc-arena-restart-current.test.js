import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

test('11850 reloads the same arena before ACK and waits for9596 and9602 before starting FIRST', () => {
    const f = npcArenaFixture('npc-restart-current', 1003)
    try {
        f.prepare()
        f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
        f.ready()
        f.call('KiboDuelSurrender')
        const before = structuredClone(f.state()),
            old = before.combat.npcDuel
        assert.equal(before.multiCampaign.arena_status, 7)
        const packets = f.call('MultiCampaignRestart')
        const cut = packets.findIndex((p) => p.id === 9103)
        assert(cut >= 0 && cut < packets.findIndex((p) => p.id === 11850))
        assert.deepEqual(
            f.decode(packets, 'CSProtoWorldMapSync').map((p) => [p.cmd, p.map_id]),
            [[256, old.map_id]],
        )
        const mode = packets.findIndex((p) => p.id === 9142)
        assert(mode > cut && mode < packets.findIndex((p) => p.id === 11850))
        assert.deepEqual(f.decode(packets, 'SCProtoServerDamageModeSync'), [{ is_server_damage: false }])
        assert(packets.some((p) => p.id === 11823))
        assert(!packets.some((p) => [11700, 11064, 11800].includes(p.id)))
        assert.equal(f.state().combat.npcDuel.generation, old.generation + 1)
        const trainerGuid = old.enemy_attributes.hero_info.hero_guid
        const freshRun = f.state().combat.npcDuel
        assert.equal(freshRun.enemy_attributes.hero_info.hero_guid, trainerGuid)
        const removed = f.decode(packets, 'SCProtoBatchObjDisappearNtf').flatMap((p) => p.obj.map((o) => o.agent_uid))
        assert(removed.includes(trainerGuid))
        // The same NPC can send its previous OnStop during the reload.
        const late = f.call('KiboDuelPlaySummonActionFinish', { uuid: trainerGuid })
        assert(!late.some((p) => p.id === 11811))
        assert.deepEqual(f.state().combat.npcDuel.summon_actions, freshRun.summon_actions)
        assert.equal(f.state().multiCampaign.arena_status, 2)
        assert.deepEqual(f.state().worldHistory, before.worldHistory)
        assert.deepEqual(f.state().kiboDuelRecords, before.kiboDuelRecords)
        assert.equal(f.state().kiboDuelLoadingCompleteAt, undefined)
        assert(!f.call('MultiCampaignRestart').some((p) => p.id === 9103))
        assert.throws(() => f.call('MultiCampaignPlayerLoadFinish'), /not been published/)
        const loaded = f.call('MultiCampaignPlayerLoaded')
        assert(loaded.some((p) => p.id === 11700))
        const entities = f
            .decode(loaded, 'SCProtoBatchObjAppearNtf')
            .flatMap((p) => p.obj)
            .filter((p) => p.obj.obj_type === 20)
        assert.equal(entities.length, 16)
        assert(entities.every((p) => !old.actors[p.agent_uid]))
        assert(!f.call('MultiCampaignPlayerLoaded').some((p) => p.id === 11064))
        const ready = f.call('MultiCampaignPlayerLoadFinish')
        assert.deepEqual(
            f.decode(ready, 'SCProtoKiboDuelArenaInfoSync').map((p) => p.status),
            [1, 2, 3],
        )
        assert.equal(f.decode(ready, 'SCProtoKiboDuelArenaCardInfoSync').at(-1).pet_guids.length, 8)
        const initial = f.decode(ready, 'SCProtoKiboDuelArenaActionPointSync')
        assert.equal(initial.length, 1)
        assert.equal(initial[0].current_points, 100)
        assert.equal(initial[0].max_points, 300)
        assert.equal(f.state().combat.npcDuel.energy, undefined)
        assert.equal(f.decode(ready, 'SCProtoKiboDuelArenaFirstInfoSync')[1].pet_guid, '0')
        const trainer = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr.hero_info
        const snapshots = f.decode(f.call('MapLoadFinish'), 'CSProtoSkillChgNtf')
        assert.equal(snapshots.length, 1)
        const [snapshot] = snapshots
        assert.equal(snapshot.guid, trainer.hero_guid)
        assert.equal(snapshot.force_flush, false)
        const ids = new Set(trainer.skills.map((s) => s.skill_id))
        assert.equal(snapshot.skill_info.length, ids.size)
        assert.deepEqual(new Set(snapshot.skill_info.map((s) => s.skill_id)), ids)
        const logic = new Map(f.tables.get('skillsub_logic').map((row) => [row.skillId, row]))
        for (const skill of snapshot.skill_info) {
            assert.equal(skill.segment, logic.get(skill.skill_id).coolDownCount)
            assert.equal(skill.cd_time_p, '0')
        }
        assert(!f.call('MapLoadFinish').some((p) => p.id === 10800))
        const selected = f.decode(ready, 'SCProtoKiboDuelArenaCardInfoSync').at(-1).pet_guids[1]
        f.call('KiboDuelArenaSetFirstReq', { pet_guid: selected })
        const confirmed = f.call('KiboDuelArenaFirstConfirmReq')
        assert.deepEqual(
            confirmed.map((p) => p.id).filter((id) => [11803, 11813, 11802, 11807, 11800].includes(id)),
            [11803, 11813, 11802, 11802, 11807, 11800],
        )
        const picks = f.decode(confirmed, 'SCProtoKiboDuelArenaFirstInfoSync')
        assert.equal(picks[0].pet_guid, selected)
        const opponent = Object.values(f.state().combat.npcDuel.actors).find((a) => a.camp === 2)
        assert.equal(picks[1].pet_guid, opponent.source_guid)
        f.advance(Math.ceil(f.state().combat.npcDuel.intro_until * 1000) - f.nowMs)
        f.tick()
        assert.equal(f.state().multiCampaign.arena_status, 4)
        const fresh = f.state().combat.npcDuel
        assert.equal(Object.keys(fresh.in_fight).length, 2)
        assert(
            Object.keys(fresh.in_fight).some(
                (id) => fresh.actors[id].camp === 1 && fresh.actors[id].source_guid === selected,
            ),
        )
    } finally {
        f.close()
    }
})
