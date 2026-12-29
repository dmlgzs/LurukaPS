import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPets, petGrade } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'
import { heroBattleLimits, heroModules, petModules } from '../src/battle.js'
import { combatState } from '../src/combat-state.js'
import { recordPetCooldown } from '../src/hero-cooldowns.js'

test('6523 favor level up updates the carrier and fed pet without resetting SP or sending the warehouse', (t) => {
    const f = petModelFixture('fruit-favor-delta')
    t.after(() => f.store.close())
    const { guid, owner, sameSpecies } = f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.lv = 50
        syncLinkPower(f.tables, s)
        const [pet, other] = createPets(f.tables, s, 500072, 2, 1001, () => 0)
        createPets(f.tables, s, 500001, 3, 1001, () => 0)
        const hero = s.player.heros_info.heros[0]
        const mgr = s.player.group_mgrs.find((g) => g.type === 1)
        const group = mgr.groups.find((g) => g.id === mgr.cur_group)
        group.control = hero.guid
        group.heros[0] = { hero_id: hero.guid, pet_id: pet.guid }
        hero.pet_id = pet.guid
        Object.assign(pet, {
            hero_id: hero.guid,
            lv: 50,
            favor_lv: 1,
            favor_val: 49,
            gene_infos: [532049, 533008, 533076, 533029, 533079, 533062, 533014, 533089].map((gene_id, i) => ({
                pos: i + 1,
                gene_id,
                gene_lv: 1,
            })),
        })
        grantRewards(f.tables, s, [{ itemtype: 3, itemid: 1750038, itemnum: 1 }])
        return { guid: pet.guid, owner: hero.guid, sameSpecies: other.guid }
    })
    f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
    f.call('MapLoadFinish')
    f.store.transact(f.session.id, 0, (s) => {
        combatState(s, f.game.clock()).petSp = { [guid]: 17 }
    })
    const packets = f.call('UseGeneFruitReq', { pet_id: guid, item_id: 1750038, slot_pos: 5 })

    const decode = (id) =>
        packets.filter((p) => p.id === id).map((p) => f.protocol.decode(f.protocol.byId.get(id).rsp, p.payload))
    const profiles = decode(6517).flatMap((msg) => msg.pet_infos.pets)
    assert.deepEqual(
        profiles.map((p) => p.guid),
        [guid],
    )
    assert.equal(profiles[0].favor_lv, 2)
    assert.equal(profiles[0].favor_val, 7)
    const updates = decode(10006).map((msg) => msg.heros)
    assert.deepEqual(
        updates.map((rows) => rows.map((row) => row.hero_guid)),
        [[guid], [owner, guid, sameSpecies]],
    )
    const book = (actor) => actor.modules.find((m) => m.module_type === 8)
    assert(book(updates[1][1]))
    assert.deepEqual(book(updates[1][1]), book(updates[1][2]))
    const bonus = updates[1][0].modules.find((m) => m.module_type === 11).sub_modules[0].attrs.attrs
    assert.equal(Number(bonus.find((a) => a.attr_id === 2001).attr_val), 20)
    assert.deepEqual(
        updates[0][0].modules[0],
        updates[1][1].modules.find((m) => m.module_type === 5),
    )
    assert.equal(f.state().combat.petSp[guid], 17)
    assert(!packets.some((p) => [6547, 10800, 10009].includes(p.id)))
    assert(
        packets.some((p) => p.id === 11020),
        'favor attainment still updates the handbook',
    )
    assert(packets.findIndex((p) => p.id === 6517) < packets.findIndex((p) => p.id === 6523))
})

// 20261226203109:10–16. Recreate the old slot from the earlier snapshot
// of this instance, without storing the player's or pet's real identifiers.
test('6523 equipped replacement publishes the same gene module twice before profile, inventory and callback', () => {
    const f = petModelFixture('pet-live-feed')
    const { tables, protocol } = f
    try {
        const guid = f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 50
            syncLinkPower(tables, s)
            const [pet] = createPets(tables, s, 500072, 2, 1001, () => 0)
            const hero = s.player.heros_info.heros[0]
            const manager = s.player.group_mgrs.find((g) => g.type === 1)
            const group = manager.groups.find((g) => g.id === manager.cur_group)
            hero.pet_id = pet.guid
            group.heros[0] = { hero_id: hero.guid, pet_id: pet.guid }
            group.control = hero.guid
            Object.assign(pet, {
                hero_id: hero.guid,
                lv: 50,
                favor_lv: 10,
                favor_val: 0,
                feature: 13,
                // The observed max-favor 6517 kept its previous day and no 162 row.
                daily_favor_time: 1798228270,
                daily_favor_count: 0,
                daily_favor_val: [{ source_type: 160, favor_val: 0 }],
                mutation_times: 31,
                gene_state: 4,
                gene_infos: [532049, 533008, 533076, 533029, 533079, 533062, 533014, 533089].map((gene_id, i) => ({
                    pos: i + 1,
                    gene_id,
                    gene_lv: 1,
                })),
                comprehension: pet.comprehension.map((row) => {
                    const level = [1, 7].includes(row.attr_id) ? 7 : 4
                    const config = tables
                        .get('pet_talent_upgrade')
                        .find((r) => r.attrId === row.attr_id && r.level === level)
                    return { ...row, level, init_level: level, value: config.InterA, cur_exp: 0 }
                }),
            })
            pet.grade = petGrade(tables, pet)
            grantRewards(tables, s, [{ itemtype: 3, itemid: 1750038, itemnum: 1 }])
            return pet.guid
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        f.store.transact(f.session.id, 0, (state) => {
            const pet = state.pets.find((p) => p.guid === guid)
            const hero = state.player.heros_info.heros.find((h) => h.guid === pet.hero_id)
            const max = heroBattleLimits(petModules(tables, state, pet, [heroModules(tables, state, hero)])).hp
            const now = f.game.clock()
            const combat = combatState(state, now)
            combat.friendlyPets = {
                [guid]: {
                    uuid: guid,
                    version: 1,
                    hp: max - 7,
                    max_hp: max,
                    alive_state: 0,
                    duration: 30,
                    remaining: 0,
                },
            }
            combat.petSp = { [guid]: 17 }
            const logic = tables
                .get('skillsub_logic')
                .find(
                    (r) =>
                        r.coolDownCount === 0 &&
                        r.coolDown > 0 &&
                        pet.inherent_skills.some((s) => s.skill_id === r.skillId),
                )
            assert.ok(
                recordPetCooldown({ tables, state, now }, pet, {
                    skill: {
                        skill_id: logic.skillId,
                        begin_time: String(now * 1000),
                        cd_time_p: String(now * 1000 + logic.coolDown),
                    },
                }),
            )
        })
        const feed = () => f.call('UseGeneFruitReq', { pet_id: guid, item_id: 1750038, slot_pos: 5 })
        const prior = f.state()
        assert.equal(prior.pets.find((p) => p.guid === guid).grade, 10640)
        const encode = protocol.encode.bind(protocol)
        protocol.encode = (name, value, ...args) => {
            if (
                name === protocol.byId.get(10006).rsp &&
                value.heros.some((h) => h.hero_guid === guid && h.modules?.some((m) => m.module_type === 4))
            )
                throw Error('full pet attributes failed')
            return encode(name, value, ...args)
        }
        try {
            assert.throws(feed, /full pet attributes failed/)
        } finally {
            protocol.encode = encode
        }
        assert.deepEqual(f.state(), prior)
        const packets = feed()
        const trace = packets.filter((p) => [10006, 11880, 6517, 5008, 6523, 10009, 6547, 10800].includes(p.id))
        assert.deepEqual(
            trace.map((p) => p.id),
            [10006, 11880, 10006, 6517, 5008, 6523],
        )
        const decode = (p) => protocol.decode(protocol.byId.get(p.id).rsp, p.payload)
        const [delta, full] = [trace[0], trace[2]].map((p) => {
            const rows = decode(p).heros
            assert.deepEqual(
                rows.map((r) => [r.hero_guid, r.hero_conf_id, r.type]),
                [[guid, 500072, 2]],
            )
            return rows[0].modules
        })
        assert.deepEqual(
            delta.map((m) => m.module_type),
            [5],
        )
        assert.ok(full.some((m) => m.module_type === 4))
        const movement = full.flatMap((m) =>
            m.sub_modules.flatMap((sub) =>
                sub.attrs.attrs
                    .filter((a) => [35, 36].includes(a.attr_id))
                    .map((a) => [m.module_type, a.attr_id, Number(a.attr_val)]),
            ),
        )
        assert.deepEqual(movement, [
            [6, 35, 79999],
            [6, 36, 96000],
        ])
        assert.deepEqual(
            delta[0],
            full.find((m) => m.module_type === 5),
        )
        const [gene] = delta[0].sub_modules
        assert.deepEqual(Object.fromEntries(gene.attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)])), {
            2005: 750,
            2001: 200,
            2003: 75,
            105: 1860,
            1005: 170,
            56: 1500,
            7: 300,
            8: 830,
        })
        const expected = [532049, 533008, 533076, 533029, 533011, 533062, 533014, 533089]
        assert.deepEqual(gene.skills.skills.map((s) => s.skill_id).sort(), [...expected].sort())
        assert.ok(gene.skills.skills.every((s) => s.skill_lv === 1))
        const rows = decode(trace[3]).pet_infos.pets
        assert.deepEqual(
            rows.map((p) => [p.guid, p.grade, p.gene_state]),
            [[guid, 10806, 8]],
        )
        assert.deepEqual(
            rows[0].gene_infos.map((g) => g.gene_id),
            expected,
        )
        const state = f.state()
        const saved = state.pets.find((p) => p.guid === guid)
        assert.ok(rows[0].gene_infos.every((g) => g.gene_lv === 0))
        assert.ok(saved.gene_infos.every((g) => g.gene_lv === 1))
        assert.equal(saved.grade, 10806)
        assert.equal(saved.speed, 10000)
        assert.equal(saved.hero_id, prior.pets.find((p) => p.guid === guid).hero_id)
        assert.equal(saved.mutation_times, 31)
        assert.equal(rows[0].daily_favor_time, 1798228270)
        assert.deepEqual(rows[0].daily_favor_val, [{ source_type: 160, favor_val: 0 }])
        assert.deepEqual(saved.daily_favor_val, rows[0].daily_favor_val)
        assert.equal(state.petCaressPeriods?.[guid], prior.petCaressPeriods?.[guid])
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(f.state().pets.find((p) => p.guid === guid).daily_favor_time, 1798228270)
        assert.deepEqual(state.combat.friendlyPets[guid], prior.combat.friendlyPets[guid])
        assert.equal(state.combat.petSp[guid], 17)
        assert.deepEqual(state.combat.heroCooldowns.actors[guid], prior.combat.heroCooldowns.actors[guid])
        assert.ok(!state.player.sbag_infos.items.some((i) => i.itemid === 1750038 && i.itemnum))
    } finally {
        f.store.close()
    }
})
