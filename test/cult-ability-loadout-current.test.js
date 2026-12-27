import test from 'node:test'
import assert from 'node:assert/strict'
import { permanentFixture } from './growup-permanent-fixture.js'
import { effectiveGrowupSkills } from '../src/growup-skills.js'
import { cultArchiveLoadout } from '../src/cult-archive-trial.js'
import { createCultRoster, ensureCultFormation } from '../src/cult-formation.js'
import { ErrorCode } from '../src/error-codes.js'

test('5983 rejects a dead trial control and publishes a living replacement before acknowledgement', () => {
    const f = permanentFixture('cult-switch-living')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 248)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        const group = (s) => s.player.group_mgrs.find((m) => m.type === 8).groups[0]
        const before = group(f.state())
        const [dead, live] = before.heros.filter((slot) => slot.hero_id !== before.control).map((slot) => slot.hero_id)
        f.store.transact(f.session.id, 0, (s) => {
            Object.assign(
                s.player.heros_info.battle_infos.find((row) => row.hero_id === dead),
                { hp: 0, alive_state: 1 },
            )
        })
        const select = (control) => f.call('SwitchWorldGroupControl', { type: 8, control, switch_type: 57 })
        const saved = structuredClone(f.state())
        assert.throws(() => select(dead), { code: ErrorCode.GroupHeroDead })
        assert.deepEqual(f.state(), saved)
        const packets = select(live)
        const ack = packets.findIndex((p) => p.id === 5983)
        const update = packets
            .slice(0, ack)
            .filter((p) => p.id === 5008)
            .flatMap((p) => f.protocol.decode(f.protocol.byId.get(5008).rsp, p.payload).group_mgrs)
            .find((m) => m.type === 8)
        assert(ack > 0)
        assert.equal(update.src, 1)
        assert.equal(update.groups[0].control, live)
        assert.equal(group(f.state()).control, live)
        assert.deepEqual(group(f.state()).heros, before.heros)
    } finally {
        f.store.close()
    }
})

test('5988 publishes the linked cultivation companion as trialPet on preview, entry and reconnect', () => {
    const name = 'cult-hero-trial-binding'
    const f = permanentFixture(name)
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 248)
        const owned = structuredClone(f.state().player.heros_info.heros)
        const check = (packets) => {
            const data = f.decode(packets, 'CSProtoTrialDatas')
            assert.equal(data.trial_heros.length, 3)
            const manager = f.state().player.group_mgrs.find((m) => m.type === 8)
            const slots = manager.groups.find((g) => g.id === manager.cur_group).heros
            const source = f.state().cultTrial ?? f.state().cultTrialPreparation
            for (const hero of data.trial_heros) {
                const slot = slots.find((s) => s.hero_id === hero.guid)
                assert.equal(hero.trial_pet, slot.pet_id)
                assert.equal(hero.pet_id, '0')
                assert.equal(hero.type, 2)
                assert.equal(data.trial_pets.find((p) => p.guid === hero.trial_pet).hero_id, hero.guid)
                assert.equal(source.heroes.find((h) => h.guid === hero.guid).pet_id, slot.pet_id)
            }
            assert.deepEqual(f.state().player.heros_info.heros, owned)
        }
        check(f.call('GetTrialGroup', { u32: 60001 }))
        check(f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 }))
        const login = f.protocol.byName.get('CSProtoEnterGame')
        check(
            f.game.dispatch(
                {},
                { id: login.id, seq: 1, payload: f.protocol.encode(login.req, { open_id: name, reconnect: true }) },
            ),
        )
    } finally {
        f.store.close()
    }
})

test('5989 and 9610 choose active pet slots once per generation and agree with 10006', () => {
    const f = permanentFixture('cult-pet-slot-order')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 248)
        const owned = structuredClone(f.state().pets)
        const rolls = [1, 0, 1, 0, 1, 0]
        let generated = 0
        f.game.activities.trialRandomInt = (limit, max) => {
            if (max !== undefined) return limit
            if (limit === f.tables.get('pet_hobby').length) return generated++ < 3 ? 0 : 1
            if (limit !== 2) return generated <= 3 ? 0 : limit - 1
            assert.equal(limit, 2)
            assert(rolls.length)
            return rolls.shift()
        }
        const pair = (skills) => [1, 2].map((slot) => skills.find((s) => s.skill_slot === slot).skill_id)
        // The second preview can omit unchanged 10006 modules. Apply the
        // actual deltas in order, as the client does, including on entry.
        const world = new Map()
        const check = (packets, expected) => {
            assert.equal(packets.filter((p) => p.id === 5988).length, 1)
            const profiles = f.decode(packets, 'CSProtoTrialDatas').trial_pets
            const actors = packets
                .filter((p) => p.id === 10006)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(10006).rsp, p.payload).heros)
            for (const actor of actors)
                for (const m of actor.modules)
                    if (m.module_type === 4) world.set(actor.hero_guid, m.sub_modules[0].skills.skills)
            assert.equal(profiles.length, 3)
            for (const profile of profiles) {
                const skills = world.get(profile.guid)
                assert.deepEqual(pair(profile.inherent_skills), expected[profile.customized_id])
                assert.deepEqual(pair(skills), expected[profile.customized_id])
                assert.equal(
                    skills.find((s) => s.skill_slot === 206).skill_id,
                    profile.inherent_skills.find((s) => s.skill_slot === 206).skill_id,
                )
            }
        }
        const preview = { 307: [502011, 504033], 308: [504051, 504073], 309: [507041, 504032] }
        check(f.call('GetTrialGroup', { u32: 60001 }), preview)
        const traits = (pets) => pets.map((p) => [p.speed, p.feature])
        const first = traits(f.state().cultTrialPreparation.pets)
        assert(
            first.every(
                ([speed, hobby]) =>
                    speed === f.tables.get('mount_speed')[0].min && hobby === f.tables.get('pet_hobby')[0].id,
            ),
        )
        check(f.call('GetTrialGroup', { u32: 60001 }), preview)
        assert.deepEqual(traits(f.state().cultTrialPreparation.pets), first)
        assert.equal(rolls.length, 3)
        check(f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 }), {
            307: [504033, 502011],
            308: [504073, 504051],
            309: [504032, 507041],
        })
        const restored = structuredClone(f.state())
        assert.equal(generated, 6)
        assert(
            traits(restored.cultTrial.pets).every(
                ([speed, hobby]) =>
                    speed === f.tables.get('mount_speed').at(-1).min && hobby === f.tables.get('pet_hobby')[1].id,
            ),
        )
        const saved = structuredClone(restored.cultTrial.pets)
        assert.equal(ensureCultFormation(f.tables, f.game.activities, restored, f.session.id), false)
        assert.deepEqual(restored.cultTrial.pets, saved)
        assert.equal(rolls.length, 0)
        assert.deepEqual(restored.pets, owned)
    } finally {
        f.store.close()
    }
})

test('5989 grants the trial grade once instead of also issuing the capped attack buff', () => {
    const f = permanentFixture('cult-ability-grade')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 90)
        const owned = structuredClone(f.state().player.heros_info)
        const unlock = (node) =>
            f.store.transact(f.session.id, 0, (s) => {
                const g = s.activities[60001].growup
                const tree = (g.skill_tree_data ??= { chains: [], unlocked_nodes: [] })
                tree.unlocked_nodes.push(node)
            })
        const preview = () => f.decode(f.call('GetTrialGroup', { u32: 60001 }), 'CSProtoTrialDatas').trial_heros
        unlock(104)
        const before = preview()
        assert.equal(before.find((h) => h.conf_id === 101010).hero_grade, 0)
        unlock(105)
        const heroes = preview()
        assert.equal(heroes.find((h) => h.conf_id === 101010).hero_grade, 1)
        assert.deepEqual(
            heroes.filter((h) => h.conf_id !== 101010).map((h) => h.hero_grade),
            [6, 6],
        )
        assert.deepEqual(
            heroes.map((h) => h.guid),
            before.map((h) => h.guid),
        )
        assert.deepEqual(preview(), heroes)
        const ids = f.state().cultAbilityElements.elements.map((e) => e.element_conf_id)
        assert(!ids.includes(16001020))
        assert(ids.includes(16001023))
        assert.deepEqual(f.state().player.heros_info, owned)
        f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        assert.equal(f.state().cultTrial.heroes.find((h) => h.conf_id === 101010).hero_grade, 1)
        const after = f.state().player.heros_info
        const trial = new Set(heroes.map((h) => h.guid))
        assert.equal(after.battle_infos.filter((b) => trial.has(b.hero_id)).length, 3)
        assert.deepEqual({ ...after, battle_infos: after.battle_infos.filter((b) => !trial.has(b.hero_id)) }, owned)
    } finally {
        f.store.close()
    }
})

test('60002 archive uses the selected trial grade node independently of the live cultivation run', () => {
    const f = permanentFixture('cult-grade-archive')
    try {
        const config = f.system.config(60002)
        const live = { skill_tree_data: { chains: [], unlocked_nodes: [603, 609] } }
        const run = {
            activity_id: 60002,
            archive_id: 1,
            archive: { skill_tree_data: { chains: [], unlocked_nodes: [603] } },
        }
        const catalog = {
            tables: f.tables,
            rows: [{ id: 60002, systemId: 60002 }],
            growup: { tables: f.tables, condition: () => false },
        }
        assert.equal(cultArchiveLoadout(catalog, run, config, live).trialGrade, undefined)
        run.archive.skill_tree_data.unlocked_nodes.push(609)
        assert.deepEqual(cultArchiveLoadout(catalog, run, config, live).trialGrade, {
            template: 31009,
            grade: 1,
            buff: 16002005,
        })
    } finally {
        f.store.close()
    }
})

test('current ability conditions latch and normal examination issues the official 60-level tier at magic248', () => {
    const f = permanentFixture('cult-ability-loadout')
    try {
        f.unlock()
        f.start()
        f.call('EnterWorldMap', { map_id: 101001, point_id: 10100101 })
        f.atTrial(1, 90)
        f.store.transact(f.session.id, 0, (s) => {
            s.activities[60001].growup.growup_train_attr.find((a) => a.attr_id === 101).attr_value = 248
        })
        const before = f.state(),
            owned = structuredClone(before.player.heros_info)
        const packets = f.call('GetTrialGroup', { u32: 60001 })
        const preview = f.state().cultTrialPreparation
        assert(preview, 'the actual5989 handler must succeed')
        assert.deepEqual(
            preview.heroes.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.deepEqual(
            preview.pets.map((p) => p.customized_id),
            [307, 308, 309],
        )
        const wire = f.decode(packets, 'CSProtoTrialDatas')
        assert.deepEqual(
            wire.trial_heros.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.deepEqual(f.state().player.heros_info, owned)
        assert(f.g().skill_tree_data.unlocked_nodes.includes(102))
        const group = f.state().player.group_mgrs.find((m) => m.type === 8)
        f.store.transact(f.session.id, 0, (s) => {
            // Reconstruct the legacy fixed-base factory using actual20-level
            // templates, with ability evaluation deliberately disabled only
            // in this saved-input fixture. The real request must replace it.
            const input = structuredClone(s)
            input.activities[60001].growup.skill_tree_data = { chains: [], unlocked_nodes: [] }
            const legacy = createCultRoster(
                f.tables,
                {
                    tables: f.tables,
                    rows: f.game.activities.rows,
                    growup: { tables: f.tables, config: f.system.config.bind(f.system), condition: () => false },
                },
                input,
                f.session.id,
                { activity_id: 60001 },
            )
            assert.deepEqual(
                legacy.heroes.map((h) => h.hero_lv),
                [20, 20, 20],
            )
            s.cultTrialPreparation.heroes = legacy.heroes
            s.cultTrialPreparation.pets = legacy.pets
            delete s.cultTrialPreparation.loadout_fingerprint
            const g = s.player.group_mgrs.find((m) => m.type === 8).groups[0]
            g.heros = legacy.heroes.map((h, i) => ({ hero_id: h.guid, pet_id: legacy.pets[i].guid })).reverse()
            g.control = g.heros[0].hero_id
        })
        f.call('GetTrialGroup', { u32: 60001 })
        const refreshed = f.state().player.group_mgrs.find((m) => m.type === 8).groups[0]
        assert.deepEqual(refreshed.heros, [...group.groups[0].heros].reverse())
        assert.equal(refreshed.control, refreshed.heros[0].hero_id)
        const accepted = f.call('EnterCultTrial', { activity_id: 60001, trial_id: 101 })
        assert(accepted.some((p) => p.id === 9610))
        assert.deepEqual(
            f.state().cultTrial.heroes.map((h) => h.hero_lv),
            [60, 60, 60],
        )
        assert.equal(f.state().cultTrialPreparation, undefined)
        const entry = f.state().activities[60001]
        entry.growup.growup_train_attr.forEach((a) => {
            a.attr_value = 0
        })
        const latched = effectiveGrowupSkills(f.system, entry.growup, 60001)
        assert(latched.tree.unlocked_nodes.includes(102), 'attribute loss does not revoke an unlocked ability')
        const config = f.system.config(60001)
        const saved = {
            growup_train_attr: [{ attr_id: 101, attr_value: 600 }],
            skill_tree_data: { chains: [], unlocked_nodes: [] },
        }
        assert.equal(
            cultArchiveLoadout(f.game.activities, { activity_id: 60001, archive_id: 1, archive: saved }, config)
                .herointerimid,
            '30009|30010|30011',
        )
        assert.equal(before.world.map_id, 101001)
    } finally {
        f.store.close()
    }
})
