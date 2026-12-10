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
            hero_guid: String(f.state().combat.npcDuel.npc_id),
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
