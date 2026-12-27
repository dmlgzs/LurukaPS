import test from 'node:test'
import assert from 'node:assert/strict'
import { heroModules } from '../src/battle.js'
import { npc501Fixture } from './npc-arena-501-fixture.js'

test('current11801 aggregates existing hero modules and intrinsic skills;11700 keeps NPC display identity separate', () => {
    const f = npc501Fixture('duel-trainer-info-current')
    try {
        f.prepare()
        f.store.transact(f.session.id, 0, (state) => {
            const guid = state.kiboDuelGroups[0].hero
            state.player.heros_info.heros.find((h) => h.guid === guid).hero_grade = 1
        })
        const before = structuredClone(f.state()),
            group = before.kiboDuelGroups[0],
            hero = before.player.heros_info.heros.find((h) => h.guid === group.hero),
            modules = heroModules(f.tables, before, hero).modules,
            expected = new Map()
        for (const module of modules)
            for (const sub of module.sub_modules)
                for (const row of sub.attrs.attrs)
                    expected.set(row.attr_id, (expected.get(row.attr_id) ?? 0n) + BigInt(row.attr_val))
        assert(
            modules.slice(1).some((m) => m.sub_modules.some((s) => s.attrs.attrs.length)),
            'fixture exercises non-base modules',
        )
        const packets = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId }),
            info = f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr.hero_info
        assert.deepEqual(
            info.attrs.attrs,
            [...expected]
                .sort((a, b) => a[0] - b[0])
                .map(([attr_id, value]) => ({ attr_id, attr_val: value.toString() })),
        )
        const native = modules.flatMap((m) => m.sub_modules.flatMap((s) => s.skills.skills))
        assert(native.length > 0)
        for (const skill of [...native, ...group.hero_skills])
            assert(
                info.skills.some(
                    (s) =>
                        s.skill_id === skill.skill_id &&
                        s.skill_lv === skill.skill_lv &&
                        s.skill_slot === skill.skill_slot,
                ),
            )
        for (const title of ['KIBO_DUEL_SUMMON_NORM_TIMELINE_SKILL', 'KIBO_DUEL_SUMMON_KEY_TIMELINE_SKILL']) {
            const id = Number(f.tables.get('game').find((r) => r.title === title).value)
            assert(info.skills.some((s) => s.skill_id === id))
        }
        assert.deepEqual(f.state().player.heros_info.heros, before.player.heros_info.heros)
        f.call('MultiCampaignPlayerLoaded')
        assert.deepEqual(f.state().combat.npcDuel.enemy_attributes.hero_info, {
            hero_guid: '1657324662872446532',
            hero_conf_id: f.duel.worldSpawnerId,
            hero_lv: 1,
            hero_star: 0,
            hero_grade: 0,
            attrs: { attrs: [] },
            skills: [],
        })
    } finally {
        f.close()
    }
})

test('ordinary NPC trainer uses the spawner resource unit for fresh and rebuilt roster sync', () => {
    const f = npc501Fixture('duel-npc-trainer-resource-current')
    try {
        const duel = f.tables.find('kibo_duel', 1003),
            spawner = f.tables.find('world_spawner', duel.worldSpawnerId),
            unit = f.tables.find('unit', spawner.resourceId)
        assert.notEqual(duel.worldSpawnerId, unit.id, 'real ordinary NPC distinguishes spawn and model IDs')
        f.call('GMCommands', {
            cmds: duel.enemy
                .split('|')
                .slice(0, 4)
                .map((id) => ({
                    command: Buffer.from(`give 5 ${id} 1`).toString('base64'),
                })),
        })
        f.call('KiboDuelGetGroup', { u32: duel.id })
        const formation = structuredClone(f.state().kiboDuelGroups[0])
        const owned = f.state().pets.slice(0, 4)
        assert.equal(owned.length, 4, 'fixture grants four owned pets for the ordinary mixed roster')
        for (const slot of formation.pet_guids)
            if (slot.id === '0') Object.assign(slot, { id: String(owned.shift().guid), is_trial: false })
        assert.equal(formation.pet_guids.filter((pet) => pet.id !== '0').length, 8)
        f.call('KiboDuelGroupChange', { type: 6, group: formation })
        f.call('MultiCampaignCreate', { dungeon_id: duel.dungeonId })
        const before = f.state().combat.npcDuel
        assert.equal(before.enemy_attributes.hero_info.hero_conf_id, unit.id)

        const verify = (packets) => {
            const roster = f.decode(packets, 'SCProtoKiboDuelPVPAllInfoSync')[0],
                npc = roster.player_info.find((player) => player.player_camp === 2),
                card = f
                    .decode(packets, 'CSProtoKiboDuelArenaPlayerBaseInfo')[0]
                    .infos.find((player) => player.player_camp === 2)
            assert.equal(npc.attr.hero_info.hero_conf_id, unit.id)
            assert.equal(card.hero_conf_id, unit.id)
            assert.equal(npc.player_id, before.npc_id)
            assert.equal(npc.player_id, unit.id)
            assert.equal(npc.attr.hero_info.hero_guid, '1657324662872455560')
            assert.equal(card.hero_guid, npc.attr.hero_info.hero_guid)
            const trainer = f
                .decode(packets, 'SCProtoBatchObjAppearNtf')
                .flatMap((p) => p.obj)
                .find((o) => o.obj.obj_type === 23)
            assert.equal(trainer.obj.obj_data[0].cli_battle_data.unit_id, card.hero_guid)
            assert.equal(npc.attr.hero_info.hero_lv, 1)
            assert.equal(f.state().combat.npcDuel.start_time, before.start_time)
            assert.deepEqual(Object.keys(f.state().combat.npcDuel.actors), Object.keys(before.actors))
        }
        verify(f.call('MultiCampaignPlayerLoaded'))
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.npcDuel.enemy_attributes.hero_info.hero_conf_id = duel.worldSpawnerId
            state.combat.npcDuel.entities_sent = false
        })
        verify(f.call('MultiCampaignPlayerLoaded'))
    } finally {
        f.close()
    }
})
