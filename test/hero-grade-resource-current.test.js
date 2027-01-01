import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { nextHeroGrade } from '../src/hero-grade.js'
import resources from '../configs/hero-grade-elements.json' with { type: 'json' }
import { prepareHeroGradeScene } from '../src/hero-grade-elements.js'

test('current104001 sixth grade refresh and scene entry admit every table-referenced native root', () => {
    const f = petModelFixture('hero-grade-resource-current')
    try {
        f.call('GMCommand', modelCommand('give', [1, 104001, 1]))
        const id = f.state().player.heros_info.heros.find((hero) => hero.conf_id === 104001).guid,
            hero = () => f.state().player.heros_info.heros.find((row) => row.guid === id)
        f.store.transact(f.session.id, 0, (state) => {
            state.tasks = []
            state.player.heros_info.heros.find((row) => row.guid === id).hero_grade = 5
            const manager = state.player.group_mgrs.find((row) => row.type === 1),
                group = manager.groups.find((row) => row.id === manager.cur_group)
            group.heros = [{ hero_id: id, pet_id: '0' }]
            group.control = id
        })
        for (const [item, amount] of nextHeroGrade(f.tables, hero()).costs)
            f.call('GMCommand', modelCommand('give', [3, item, amount]))
        f.call('GradeUpHero', { u64: id })
        assert.equal(hero().hero_grade, 6)
        const frames = f.call('RequestHeroElement', { u64s: [id] }),
            packets = frames
                .filter((frame) => frame.id === 9204)
                .map((frame) => f.protocol.decode(f.protocol.byId.get(9204).rsp, frame.payload)),
            root = packets.flatMap((packet) => packet.add_elements).find((row) => row.element_conf_id === 104001061)
        assert(root)
        assert.equal(root.executor_id, id)
        assert.equal(root.attacker_id, id)
        assert.equal(root.element_guid, '0')
        assert.equal(root.verify_source_type, 8)
        const entry = []
        prepareHeroGradeScene({ state: f.state(), push: (name, value) => entry.push({ name, value }) })
        assert(entry.some((packet) => packet.name === 'CSProtoElementSync' && packet.value.reason === 2))
        assert(entry.flatMap((packet) => packet.value.add_elements).some((row) => row.element_conf_id === 104001061))
    } finally {
        f.store.close()
    }
})

// Scene entry rejects the whole party when one installed effect is unknown.
test('every hero of the current tables enters a scene at full grade', () => {
    const f = petModelFixture('hero-grade-scene-current')
    try {
        const top = new Map()
        for (const row of f.tables.get('hero_grade'))
            if (f.tables.find('hero', row.heroId) && !(top.get(row.heroId) > row.grade)) top.set(row.heroId, row.grade)
        const source = f.state(),
            sample = source.player.heros_info.heros[0]
        let roots = 0
        for (const [conf_id, hero_grade] of top) {
            const state = structuredClone(source),
                manager = state.player.group_mgrs.find((row) => row.type === 1),
                group = manager.groups.find((row) => row.id === manager.cur_group)
            state.player.heros_info.heros = [{ ...sample, conf_id, hero_grade }]
            group.heros = [{ hero_id: sample.guid, pet_id: '0' }]
            group.control = sample.guid
            const packets = []
            prepareHeroGradeScene({ state, push: (name, value) => packets.push(value) })
            for (const { element_conf_id } of packets.flatMap((value) => value.add_elements)) {
                assert.equal(resources.elements[element_conf_id].id, element_conf_id)
                roots++
            }
        }
        assert(top.size > 20 && roots > top.size)
    } finally {
        f.store.close()
    }
})
