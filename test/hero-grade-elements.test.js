import test from 'node:test'
import assert from 'node:assert/strict'
import { achievementFixture } from './achievement-fixture.js'
import { heroData } from '../src/player.js'
import { combatState } from '../src/combat-state.js'
import { refreshHeroGradeElements } from '../src/hero-grade-elements.js'
import { ErrorCode } from '../src/error-codes.js'
import { mainHeroConfigId } from '../src/main-hero.js'

function fixture(name) {
    const f = achievementFixture(name)
    f.store.transact(f.session.id, 0, (state) => {
        // Trusted owned-party checkpoint, no GM/default mass grant or story replay.
        state.tasks = []
        const heroes = [101010, 108001, 108002, 101003].map((id) => heroData(id, f.session.id))
        heroes[1].hero_grade = 1
        heroes[3].hero_grade = 6
        const main = heroData(mainHeroConfigId(f.tables, state.player.basic_info.sex), f.session.id)
        main.type = 1
        heroes.push(main)
        state.player.heros_info.heros = heroes
        state.player.group_mgrs = [
            {
                type: 1,
                cur_group: 1,
                src: 0,
                groups: [
                    {
                        id: 1,
                        control: heroes[0].guid,
                        group_name: '',
                        heros: heroes.slice(0, 3).map((hero) => ({ hero_id: hero.guid, pet_id: '0' })),
                    },
                ],
            },
        ]
        Object.assign(state.world, f.tables.position(f.tables.find('world_borthpos', 20005)))
    })
    const packets = (frames) =>
            frames.filter((p) => p.id === 9204).map((p) => f.protocol.decode(f.protocol.byId.get(9204).rsp, p.payload)),
        hero = (id) => f.state().player.heros_info.heros.find((h) => h.conf_id === id),
        query = (ids) => f.call('RequestHeroElement', { u64s: ids })
    return { ...f, packets, hero, query }
}

// Independent current receiver model:060006e3 queues EnterMap or missing
// actors;060006d6 applies the ordered queue on OnHeroAddPlayer. No main gate.
class Receiver {
    constructor() {
        this.actors = new Set()
        this.pending = new Map()
        this.applied = []
    }
    receive(value) {
        for (const e of value.add_elements) {
            if (value.reason === 2 || !this.actors.has(e.executor_id)) {
                if (!this.pending.has(e.executor_id)) this.pending.set(e.executor_id, [])
                this.pending.get(e.executor_id).push(e)
            } else this.applied.push(e)
        }
    }
    addPlayerHero(id) {
        this.actors.add(id)
        this.applied.push(...(this.pending.get(id) ?? []))
        this.pending.delete(id)
    }
}

test('all 24 usable heroes and 168 authored tiers remain table-driven9204 native roots (optional data audit, not the minimal protocol run)', () => {
    const f = fixture('grade9204-all-data')
    try {
        const grades = f.tables.get('hero_grade'),
            effects = f.tables.get('hero_grade_effect'),
            visited = new Set()
        assert.equal(new Set(grades.map((r) => r.heroId)).size, 24)
        assert.equal(grades.length, 168)
        for (const row of grades) {
            const hero = { ...heroData(row.heroId, f.session.id), hero_grade: row.grade },
                state = {
                    world: { map_id: 200 },
                    player: {
                        heros_info: { heros: [hero] },
                        group_mgrs: [
                            {
                                type: 1,
                                cur_group: 1,
                                groups: [{ id: 1, control: hero.guid, heros: [{ hero_id: hero.guid }] }],
                            },
                        ],
                    },
                },
                received = [],
                before = structuredClone(state.player)
            refreshHeroGradeElements(
                {
                    id: f.session.id,
                    now: 1800000000,
                    state,
                    tables: f.tables,
                    push: (name, data) => {
                        assert.equal(name, 'CSProtoElementSync')
                        received.push(
                            f.protocol.decode(
                                f.protocol.byId.get(9204).rsp,
                                f.protocol.encode(f.protocol.byId.get(9204).rsp, data),
                            ),
                        )
                    },
                },
                new Set([hero.guid]),
                combatState(state, 1800000000),
            )
            const expected = String(row.mainSkill || '')
                .split('|')
                .filter(Boolean)
                .flatMap((key) =>
                    String(effects.find((e) => e.id === Number(key)).gradeSkill || '')
                        .split('|')
                        .filter(Boolean)
                        .map(Number),
                )
            assert.deepEqual(
                received[0].add_elements.map((e) => e.element_conf_id),
                [...new Set(expected)],
            )
            for (const e of received[0].add_elements) {
                visited.add(e.element_conf_id)
                assert.equal(e.element_guid, '0')
                assert.equal(e.verify_source_type, 8)
                assert.equal(e.executor_id, hero.guid)
                assert.equal(e.attacker_id, hero.guid)
                assert.equal(e.number_layers, 1)
            }
            assert.deepEqual(state.player, before)
        }
        assert.equal(visited.size, 79)
    } finally {
        f.store.close()
    }
})

test('11904 uses official9204 for the regular party, including background grade roots, with no old ACK/replay/allocator', () => {
    const f = fixture('grade9204-query')
    try {
        const requested = f.hero(101010).guid,
            background = f.hero(108001).guid,
            before = f.state()
        const frames = f.query([requested]),
            value = f.packets(frames)[0]
        assert.equal(f.packets(frames).length, 1)
        assert(!frames.some((p) => [11113, 10706, 11904].includes(p.id)))
        assert.equal(value.reason, 0)
        assert.equal(value.force_flush_agent, requested)
        assert.deepEqual(
            value.add_elements.map((e) => [e.element_conf_id, e.executor_id]),
            [[108001277, background]],
        )
        const e = value.add_elements[0]
        assert.equal(e.element_guid, '0')
        assert.equal(e.attacker_id, background)
        assert.equal(e.creator_id, '0')
        assert.equal(e.source_id, '0')
        assert.equal(e.number_layers, 1)
        assert.equal(e.verify_source_type, 8)
        assert.equal(e.verify_source_id, 15, 'current EBattleVerifySourceId.HeroGrade, matching official9204')
        const receiver = new Receiver()
        receiver.actors.add(background)
        receiver.receive(value)
        assert.equal(receiver.applied[0].executor_id, background, 'receiver has no isMainControl filter')
        assert.deepEqual(f.packets(f.query([background]))[0].add_elements, value.add_elements)
        assert.equal(f.packets(f.query([requested, requested])).length, 1)
        assert.equal(f.state().heroGradeElementSequence, before.heroGradeElementSequence)
        assert.deepEqual(f.state().player.heros_info.heros, before.player.heros_info.heros)
        assert.deepEqual(f.state().player.sbag_infos, before.player.sbag_infos)
        const changes = f.store.db.prepare('SELECT total_changes() AS n').get().n
        f.query([requested])
        f.query([background])
        assert.equal(
            f.store.db.prepare('SELECT total_changes() AS n').get().n,
            changes,
            'initialize remains deferred, not a per-query SQLite write',
        )
        const foreign = ((1n << 56n) | (108001n << 32n) | BigInt(f.session.id + 1)).toString(),
            checkpoint = f.state()
        assert.throws(() => f.query([requested, foreign]))
        assert.deepEqual(f.state(), checkpoint)
    } finally {
        f.store.close()
    }
})

test('legacy grade migration preserves unrelated/cross-actor effects, validates old UIDs and rolls back a real9204 encoding failure', () => {
    const f = fixture('grade9204-migration')
    try {
        const a = f.hero(108001).guid,
            b = f.hero(108002).guid,
            old = ((0x3en << 57n) | (1n << 32n) | BigInt(f.session.id)).toString()
        f.store.transact(f.session.id, 0, (state) => {
            const battle = combatState(state, 1800000000)
            state.heroGradeElementSequence = 0x1ffffff // new transport needs no further reservation
            battle.hero_grade_elements = { version: 1, heroes: { [a]: [{ config_id: 108001277, uid: old }] } }
            battle.elements = {
                [old]: { op: 1, uniqueId: old, tar_id: a, buff: { cfg_id: 108001277 } },
                10001: { op: 1, uniqueId: '10001', parentUniqueId: old, tar_id: a, buff: { cfg_id: 108001274 } },
                10002: { op: 1, uniqueId: '10002', parentUniqueId: old, tar_id: b, buff: { cfg_id: 108001274 } },
                10003: {
                    op: 1,
                    uniqueId: '10003',
                    tar_id: a,
                    buff: { cfg_id: 108001277 },
                    verify_info: { source_type: 1 },
                },
            }
        })
        const before = f.state(),
            encode = f.protocol.encode
        f.protocol.encode = function (type, ...args) {
            if (type === f.protocol.byId.get(9204).rsp) throw Error('grade9204-codec')
            return encode.call(this, type, ...args)
        }
        try {
            assert.throws(() => f.query([a]), /grade9204-codec/)
        } finally {
            f.protocol.encode = encode
        }
        assert.deepEqual(f.state(), before)
        const value = f.packets(f.query([a]))[0]
        assert.deepEqual(value.del_elements.map((e) => e.element_guid).sort(), ['10001', old].sort())
        assert(!f.state().combat.elements[old])
        assert(!f.state().combat.elements['10001'])
        assert(f.state().combat.elements['10002'])
        assert(f.state().combat.elements['10003'])
        assert.equal(f.state().combat.hero_grade_elements, undefined)
        assert.deepEqual(f.packets(f.query([a]))[0].del_elements, [])
        f.store.transact(f.session.id, 0, (state) => {
            state.combat.hero_grade_elements = { version: 1, heroes: { [a]: [{ config_id: 108001277, uid: '2' }] } }
        })
        const malformed = f.state()
        assert.throws(() => f.query([a]), { code: ErrorCode.GameConfig })
        assert.deepEqual(f.state(), malformed)
    } finally {
        f.store.close()
    }
})

test('entry9204 precedes CutWorld with EnterMap caching and later11904 uses immediate reason0 after the new actor joins', () => {
    const f = fixture('grade9204-entry')
    try {
        const a = f.hero(101010).guid,
            b = f.hero(108001).guid,
            frames = f.call('EnterWorldMap', { map_id: 200, point_id: 20005 }),
            values = f.packets(frames)
        assert(values.length > 0)
        assert.equal(values[0].reason, 2)
        assert(frames.findIndex((p) => p.id === 9204) < frames.findIndex((p) => p.id === 9103))
        const receiver = new Receiver()
        receiver.actors.add(b)
        receiver.receive(values[0])
        assert.equal(receiver.applied.length, 0, 'EnterMap waits even while the old actor still exists')
        receiver.addPlayerHero(b)
        assert.equal(receiver.applied[0].element_conf_id, 108001277)
        const response = f.packets(f.query([a]))[0]
        assert.equal(response.reason, 0)
        receiver.receive(response)
        assert.equal(receiver.pending.size, 0)
        assert.deepEqual(response.add_elements, values[0].add_elements)
    } finally {
        f.store.close()
    }
})

test('Source Chiyoda grade 6 resolves its authored element metadata on map entry and element query', () => {
    const f = fixture('grade9204-chiyoda-grade6')
    try {
        const oldGuid = f.hero(101010).guid
        f.store.transact(f.session.id, 0, (state) => {
            const index = state.player.heros_info.heros.findIndex((hero) => hero.guid === oldGuid),
                hero = { ...heroData(104001, f.session.id), guid: oldGuid, hero_grade: 6 }
            state.player.heros_info.heros[index] = hero
        })
        const chiyoda = f.hero(104001)
        assert.equal(chiyoda.hero_grade, 6)
        const frames = f.call('EnterWorldMap', { map_id: 200, point_id: 20005 }),
            values = f.packets(frames),
            entry = values.find((value) => value.reason === 2)
        assert(entry)
        assert(
            entry.add_elements.some(
                (element) => element.element_conf_id === 104001061 && element.executor_id === oldGuid,
            ),
            'map entry publishes the grade-6 native element root',
        )
        const query = f.packets(f.query([oldGuid])).find((value) => value.reason === 0)
        assert(query)
        assert(
            query.add_elements.some(
                (element) => element.element_conf_id === 104001061 && element.executor_id === oldGuid,
            ),
            'element query resolves the same grade-6 root',
        )
    } finally {
        f.store.close()
    }
})
