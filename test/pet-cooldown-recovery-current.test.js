import test from 'node:test'
import assert from 'node:assert/strict'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
import { activeFormationManager } from '../src/trial-actors.js'

test('11100/11102 and9151 restore a bound pet noncharge cooldown without reviving casts or syncing unbound pets', () => {
    const f = materialServerFixture('pet-cooldown-recovery-current')
    try {
        let guid, skill
        f.store.transact(f.state().player.basic_info.id, 0, (s) => {
            fundCurrentCombatActors(f.tables, s, { heroes: [], pet: true })
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group),
                slot = group.heros[0],
                pet = s.pets[0]
            slot.pet_id = pet.guid
            pet.hero_id = slot.hero_id
            s.player.heros_info.heros.find((h) => h.guid === slot.hero_id).pet_id = pet.guid
            guid = pet.guid
            const logic = new Map(f.tables.get('skillsub_logic').map((r) => [r.skillId, r]))
            skill = pet.inherent_skills.find(
                (s) => logic.get(s.skill_id)?.coolDownCount === 0 && logic.get(s.skill_id)?.coolDown > 0,
            )
        })
        assert(skill)
        const begin = 1800000000000,
            deadline = begin + f.tables.get('skillsub_logic').find((r) => r.skillId === skill.skill_id).coolDown,
            decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload),
            info = (packets) =>
                packets
                    .filter((p) => p.id === 10800)
                    .map(decode)
                    .find((r) => r.guid === guid),
            row = (packets) => info(packets)?.skill_info.find((s) => s.skill_id === skill.skill_id),
            cast = {
                unit_id: guid,
                skill: {
                    skill_id: skill.skill_id,
                    slot: skill.skill_slot,
                    begin_time: String(begin),
                    cd_time_p: String(deadline),
                    segment: 0,
                },
                op_time: String(begin),
                verify_info: { source_type: 0, source_id: '0', battle_index: '0', related_index: '0' },
            }
        f.call('SkillStart', cast)
        f.call('SkillStop', {
            unit_id: guid,
            skill_id: String(skill.skill_id),
            op_time: String(begin + 10),
            verify_info: cast.verify_info,
        })
        assert.equal(f.state().combat.skills[guid], undefined)
        assert.equal(f.state().combat.heroCooldowns?.actors[guid]?.[skill.skill_id]?.cd_time_p, String(deadline))
        f.advanceMs(500)
        const recovered = f.call('MapLoadFinish')
        assert.equal(row(recovered).cd_time_p, String(deadline))
        assert.equal(info(recovered).force_flush, false)
        assert.equal(row(recovered).segment, 0)
        f.login()
        assert.equal(row(f.call('MapLoadFinish')).cd_time_p, String(deadline))
        f.advanceMs(deadline - begin + 1)
        assert.equal(row(f.call('MapLoadFinish')).cd_time_p, '0')
        f.store.transact(f.state().player.basic_info.id, 0, (s) => {
            const manager = activeFormationManager(s),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            for (const slot of group.heros) if (slot.pet_id === guid) slot.pet_id = '0'
            s.pets.find((p) => p.guid === guid).hero_id = '0'
            for (const hero of s.player.heros_info.heros) if (hero.pet_id === guid) hero.pet_id = '0'
        })
        assert.equal(
            info(f.call('MapLoadFinish')),
            undefined,
            'an old pet ledger entry does not authorize an unbound actor',
        )
    } finally {
        f.store.close()
    }
})
