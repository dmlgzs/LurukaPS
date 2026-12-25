import test from 'node:test'
import assert from 'node:assert/strict'
import { npcArenaFixture } from './npc-arena-501-fixture.js'

const none = { skill_id: 0 }

// KiboArenaSystemManager.GetKiboArenaDuelDefaultFormation writes two trainer
// skills with only their ID set, which stays 0 until the player picks one.
test('a duel with the client default formation enters and finishes loading without trainer skills', () => {
    const f = npcArenaFixture('arena-empty-trainer-slots', 1003)
    try {
        f.prepare()
        const saved = (state) => state.kiboDuelGroups[state.kiboDuelSlot].hero_skills,
            enter = (hero_skills) => {
                const { pet_guids, hero } = f.state().kiboDuelGroups[0]
                f.call('KiboDuelGroupChange', {
                    type: 6,
                    group: { slot: 1, pet_guids, hero, hero_skills, duel_id: f.duel.id },
                })
                f.call('SetKiboDuelCurGroup', { type: 6, cur_group: 1 })
                f.store.transact(f.session.id, 0, (state) => {
                    state.kiboDuelSlot = 1
                })
                const packets = f.call('MultiCampaignCreate', { dungeon_id: f.duel.dungeonId })
                return f.decode(packets, 'SCProtoKiboDuelSingleInfoSync')[0].attr.hero_info
            },
            load = () => {
                f.call('MultiCampaignPlayerLoaded')
                f.call('MultiCampaignPlayerLoadFinish')
            },
            cooldowns = () => f.decode(f.call('MapLoadFinish'), 'CSProtoSkillChgNtf')

        const without = enter([])
        load()
        const expected = cooldowns()
        assert.equal(expected.length, 1)
        f.call('MultiCampaignQuit')

        const trainer = enter([none, none])
        assert(trainer.skills.length > 0 && trainer.skills.every((skill) => skill.skill_id > 0))
        assert.deepEqual(trainer.skills, without.skills)
        assert.equal(saved(f.state()).length, 2, 'the client compares its formation with both saved slots')
        load()
        // As a duel that began on an earlier version recorded them.
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.npcDuel = {
                ...state.combat.npcDuel,
                trainer_skill_infos: [...state.combat.npcDuel.trainer_skill_infos, {}],
            }
        })
        const loaded = cooldowns()
        assert.deepEqual(loaded, expected)
        assert.equal(f.state().combat.npcDuel.trainer_cooldowns_sent, true)
        assert.equal(cooldowns().length, 0, 'sent once')
        f.call('MultiCampaignQuit')

        const [chosen] = String(f.duel.skillList).split('|').map(Number),
            skill = { skill_id: chosen, skill_lv: 1, skill_slot: 701, type: 1 }
        assert(enter([skill, none]).skills.some((row) => row.skill_id === chosen && row.skill_slot === 701))
    } finally {
        f.close()
    }
})
