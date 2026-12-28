import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { heroBattleConfig, heroPublishedSkills } from '../src/battle.js'
import { activeFormationManager } from '../src/trial-actors.js'
import { ErrorCode } from '../src/error-codes.js'

test('current zero-unit passive admission follows the clothing battle info actually published to the active hero', () => {
    const f = petModelFixture('clothing-passive-current')
    try {
        f.call('GMCommand', modelCommand('give', [1, 101010, 1]))
        const heroId = f.state().player.heros_info.heros.find((row) => row.conf_id === 101010).guid
        const locked = f.state()
        assert.throws(() => f.call('HeroUpdateSkin', { hero_guid: heroId, skin_id: 1010101 }), {
            code: ErrorCode.HeroSkinNotActivate,
        })
        assert.throws(() => f.call('HeroUpdateSkin', { hero_guid: '999', skin_id: 1010101 }), {
            code: ErrorCode.HeroNotExist,
        })
        assert.deepEqual(f.state(), locked)
        const grant = f.call('GMCommand', modelCommand('give', [39, 1010101, 1]))
        assert.equal(grant.filter((p) => p.id === 11902).length, 1)
        f.store.transact(f.session.id, 0, (state) => {
            const manager = activeFormationManager(state),
                group = manager.groups.find((row) => row.id === manager.cur_group)
            assert.equal(manager.type, 1)
            group.heros = group.heros.map((row, index) => ({ ...row, hero_id: index ? '0' : heroId, pet_id: '0' }))
            group.control = heroId
        })
        // Inspect the producer, without relying on later packet deduplication.
        const optimization = f.game.syncOptimization
        f.game.syncOptimization = false
        const packets = f.call('HeroUpdateSkin', { hero_guid: heroId, skin_id: 1010101 }),
            state = f.state(),
            hero = state.player.heros_info.heros.find((row) => row.guid === heroId),
            selected = heroBattleConfig(f.tables, hero),
            base = f.tables.find('hero', hero.conf_id),
            baseIds = new Set(String(base.passiveSkillList).split('|').map(Number)),
            extra = String(selected.passiveSkillList)
                .split('|')
                .map(Number)
                .filter((id) => !baseIds.has(id))
        f.game.syncOptimization = optimization
        const payload = (id) => f.protocol.decode(f.protocol.byId.get(id).rsp, packets.find((p) => p.id === id).payload)
        assert.deepEqual(
            packets.map((p) => p.id).filter((id) => [5008, 10006, 11902, 11903].includes(id)),
            [5008, 10006, 11903],
        )
        assert.deepEqual(
            payload(5008).heros_info.heros.map((h) => h.guid),
            [heroId],
        )
        assert.deepEqual(
            payload(10006).heros.map((h) => h.hero_guid),
            [heroId],
        )
        assert.deepEqual(
            payload(10009).infos.map((h) => h.uuid),
            [heroId],
        )
        assert.equal(selected.id, 10101001)
        assert.deepEqual(extra, [19999994])
        const passive = extra[0],
            attr = packets.find((row) => row.id === f.protocol.byName.get('CSProtoHeroAttrInfoSync').id),
            info = f.protocol
                .decode(f.protocol.byId.get(attr.id).rsp, attr.payload)
                .heros.find((row) => row.hero_guid === heroId)
        assert(
            info.modules.some((module) =>
                module.sub_modules.some((sub) => sub.skills?.skills.some((skill) => skill.skill_id === passive)),
            ),
        )
        assert(heroPublishedSkills(f.tables, state, hero).some((row) => row.skill_id === passive))
        const index = String((BigInt(f.session.id) << 32n) | 1n),
            request = {
                unit_id: '0',
                skill: { skill_id: passive },
                op_time: '1',
                verify_info: { battle_index: index, source_type: 0 },
            },
            vitals = structuredClone(state.player.heros_info.battle_infos),
            attributes = structuredClone(state.player.attr_infos),
            key = `local-passive:${passive}:${index}`
        f.call('SkillStart', request)
        assert.equal(
            f.state().combat.skills[key].unit_id,
            '0',
            'A zero-unit passive never impersonates the controlling hero',
        )
        assert.equal(f.state().combat.skills[key].skill.skill_id, passive)
        assert.deepEqual(f.state().player.heros_info.battle_infos, vitals)
        assert.deepEqual(f.state().player.attr_infos, attributes)
        const before = f.state()
        assert.throws(
            () => f.call('SkillStart', { ...request, skill: { skill_id: base.attackSkill } }),
            /Missing combat actor/,
        )
        assert.throws(
            () => f.call('SkillStart', { ...request, verify_info: { battle_index: index, source_type: 13 } }),
            (error) => error.code === ErrorCode.FunctionClosed,
        )
        assert.throws(
            () => f.call('SkillStart', { ...request, verify_info: { battle_index: '0', source_type: 0 } }),
            /Missing local item skill index/,
        )
        assert.deepEqual(f.state(), before)
        const stop = {
            unit_id: '0',
            skill_id: String(passive),
            op_time: '2',
            verify_info: { battle_index: '0', related_index: '0', source_type: 0 },
        }
        f.call('SkillStop', stop)
        f.call('SkillStop', stop)
        assert.equal(f.state().combat.skills[key], undefined)
        f.call('HeroUpdateSkin', { hero_guid: heroId, skin_id: 0 })
        const resetHero = f.state().player.heros_info.heros.find((row) => row.guid === heroId)
        assert.equal(heroBattleConfig(f.tables, resetHero).id, 10101000)
        assert(heroPublishedSkills(f.tables, f.state(), resetHero).some((row) => row.skill_id === passive))
        f.call('SkillStart', { ...request, verify_info: { battle_index: String(BigInt(index) + 1n), source_type: 0 } })
        f.call('SkillStop', stop)
        assert.deepEqual(f.state().player.heros_info.battle_infos, vitals)
        assert.deepEqual(f.state().player.attr_infos, attributes)
    } finally {
        f.store.close()
    }
})
