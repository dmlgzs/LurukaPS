import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
import { nextHeroGrade, heroGradeEffects } from '../src/hero-grade.js'
import { combatState } from '../src/combat-state.js'

const elements = (f, packets) =>
    packets
        .filter((p) => p.id === 9204)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(9204).rsp, p.payload).add_elements)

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
