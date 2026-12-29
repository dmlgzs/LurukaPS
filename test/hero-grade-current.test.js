import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { nextHeroGrade, heroGradeEffects, heroGradeElementIds, heroGradeRows } from '../src/hero-grade.js'
import { combatState } from '../src/combat-state.js'
import { heroSkillSlotBindings, heroPublishedSkills } from '../src/battle.js'

const elements = (f, packets) =>
    packets
        .filter((p) => p.id === 9204)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9204).rsp, p.payload).add_elements)

test('6055 keeps grade changes visible for missing legacy star fields through a team switch and login', (t) => {
    const f = petModelFixture('legacy-grade-star')
    t.after(() => f.store.close())
    const give = (type, id, n = 1) => f.call('GMCommand', modelCommand('give', [type, id, n]))
    give(1, 101003)
    const hero = () => f.state().player.heros_info.heros.find((h) => h.conf_id === 101003)
    const id = hero().guid
    f.store.transact(f.session.id, 0, (state) => {
        const target = state.player.heros_info.heros.find((h) => h.guid === id)
        delete target.hero_star
        target.hero_grade = 1
        target.system_skill_levels = [1, 3, 1, 1, 1, 1]
    })
    f.call('QuickChangeGroupInfo', { type: 1, id: 2, infos: [{ hero_guid: id }] })
    for (const [item, cost] of nextHeroGrade(f.tables, hero()).costs) give(3, item, cost)
    const read = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    const check = (h) => {
        assert.equal(h.hero_star, 0)
        assert.equal(h.hero_grade, 2)
    }
    const frames = f.call('GradeUpHero', { u64: id })
    const ack = frames.findIndex((p) => p.id === 6055)
    assert(ack > 0)
    check(
        frames
            .slice(0, ack)
            .filter((p) => p.id === 5008)
            .flatMap((p) => read(p).heros_info?.heros ?? [])
            .find((h) => h.guid === id),
    )
    f.call('SwitchWorldGroup', { type: 1, group_id: 2 })
    const roots = elements(f, f.call('RequestHeroElement', { u64s: [id] })).filter((row) => row.executor_id === id)
    assert.deepEqual(
        roots.map((row) => row.element_conf_id),
        [101003214],
    )
    assert(heroSkillSlotBindings(f.tables, f.state(), hero()).get(10100343).has(3))
    assert.equal(heroPublishedSkills(f.tables, f.state(), hero()).find((row) => row.skill_id === 10100343).skill_lv, 3)
    const login = f.call('EnterGame', { open_id: f.name }, {})
    check(read(login.find((p) => p.id === 5001)).data.heros_info.heros.find((h) => h.guid === id))
    assert.equal(hero().hero_star, undefined)
})

test('grade definitions stay independent of caller edits, actor identity and later grade changes', () => {
    const h = { conf_id: 101003, hero_grade: 2 }
    const current = heroGradeEffects(h)
    current.elements.length = 0
    current.switches.clear()
    current.attrs.set(77, 9000)
    heroGradeElementIds(h.conf_id).clear()
    heroGradeRows(h.conf_id)[2].mainSkill = ''
    const other = heroGradeEffects({ ...h })
    assert.deepEqual(other.elements, [101003214])
    assert.equal(other.switches.get(10100312), 10100343)
    assert(!other.attrs.has(77))
    assert(heroGradeElementIds(h.conf_id).has(101003214))
    h.hero_grade = 1
    assert(!heroGradeEffects(h).switches.has(10100312))
})

test('current103002 grade-up sends current profile before6055 and restores its native9204 roots without old replay or partial codec writes', () => {
    const f = petModelFixture('hero-grade-current'),
        request = (id) => f.call('RequestHeroElement', { u64s: [id] })
    try {
        f.call('GMCommand', modelCommand('give', [1, 103002, 1]))
        const id = f.state().player.heros_info.heros.find((h) => h.conf_id === 103002).guid,
            hero = () => f.state().player.heros_info.heros.find((h) => h.guid === id)
        f.store.transact(f.session.id, 0, (s) => {
            const manager = s.player.group_mgrs.find((m) => m.type === 1),
                group = manager.groups.find((g) => g.id === manager.cur_group)
            group.heros = [{ hero_id: id, pet_id: '0' }]
            group.control = id
        })
        assert.equal(hero().hero_grade, 0)
        assert.deepEqual(elements(f, request(id)), [])
        const next = nextHeroGrade(f.tables, hero())
        for (const [item, count] of next.costs) f.call('GMCommand', modelCommand('give', [3, item, count]))
        const upgraded = f.call('GradeUpHero', { u64: id }),
            sync = f.protocol.byName.get('CSProtoSyncPlayerData'),
            syncIndex = upgraded.findIndex(
                (p) =>
                    p.id === sync.id &&
                    f.protocol.decode(sync.rsp, p.payload).heros_info?.heros.some((h) => h.guid === id),
            ),
            replyIndex = upgraded.findIndex((p) => p.id === 6055)
        assert(syncIndex >= 0 && replyIndex > syncIndex)
        const synced = f.protocol
            .decode(sync.rsp, upgraded[syncIndex].payload)
            .heros_info.heros.find((h) => h.guid === id)
        assert(Object.hasOwn(synced, 'hero_star'))
        assert.equal(synced.hero_star, 0)
        assert(Object.hasOwn(synced, 'hero_grade'))
        assert.equal(synced.hero_grade, 1)
        const expected = heroGradeEffects(hero()).elements
        assert(expected.includes(103002453))
        const before = f.state(),
            packet = f.game.packet
        try {
            f.game.packet = function (name, ...args) {
                if (name === 'CSProtoElementSync') throw Error('current-grade-codec')
                return packet.call(this, name, ...args)
            }
            assert.throws(() => request(id), /current-grade-codec/)
            assert.deepEqual(f.state(), before)
        } finally {
            f.game.packet = packet
        }
        const first = request(id),
            roots = elements(f, first)
        assert(!first.some((p) => [11904, 11113, 10706].includes(p.id)))
        assert.deepEqual(
            roots.map((e) => e.element_conf_id),
            expected,
        )
        assert(
            roots.every(
                (e) =>
                    e.element_guid === '0' &&
                    e.executor_id === id &&
                    e.attacker_id === id &&
                    e.verify_source_type === 8,
            ),
        )
        const sequence = f.state().heroGradeElementSequence
        f.store.transact(f.session.id, 0, (s) => {
            combatState(s, f.game.clock()).elements['12345'] = {
                op: 1,
                uniqueId: '12345',
                tar_id: id,
                buff: { cfg_id: expected[0] },
                verify_info: { source_type: 1 },
            }
        })
        const again = request(id),
            wire = f.protocol.decode(f.protocol.byId.get(9204).rsp, again.find((p) => p.id === 9204).payload)
        assert.deepEqual(wire.del_elements, [])
        assert.deepEqual(wire.add_elements, roots)
        assert.equal(f.state().heroGradeElementSequence, sequence)
        assert(f.state().combat.elements['12345'])
        assert.deepEqual(f.state().player.heros_info.heros, before.player.heros_info.heros)
    } finally {
        f.store.close()
    }
})
