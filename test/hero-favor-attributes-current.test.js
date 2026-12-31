import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables, heroData, seedPlayer } from '../src/player.js'
import { heroModules, heroBattleLimits, petModules } from '../src/battle.js'
import { petData } from '../src/pets.js'
import { grantRewards } from '../src/rewards.js'
import { dormTopics } from '../src/home-dorm.js'
import { achievementFixture } from './achievement-fixture.js'
import { materialServerFixture } from './material-blueprint-current-fixture.js'
import { fundCurrentCombatActors } from './combat-normal-current-fixture.js'
function attrs(actor) {
    return new Map(
        actor.modules
            .find((m) => m.module_type === 0)
            .sub_modules[0].attrs.attrs.map((a) => [a.attr_id, Number(a.attr_val)]),
    )
}
const actors = (f, frames) =>
    frames
        .filter((p) => p.id === 10006)
        .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros)

test('10006 max HP truncates the combined base before modifiers for both heroes and pets', () => {
    // 20261215214826: 6517/10009 pet 5102, 5001 hero 4598.
    const module = (module_type, pairs) => ({
        module_type,
        sub_modules: [{ attrs: { attrs: pairs.map(([attr_id, val]) => ({ attr_id, attr_val: String(val) })) } }],
    })
    const pet = {
        modules: [
            module(5, [
                [2005, 750],
                [1005, 170],
            ]),
            module(4, [
                [2005, 481],
                [5, 38078425],
            ]),
        ],
    }
    const hero = {
        modules: [
            module(11, [[2005, 360]]),
            module(2, [
                [2005, 360],
                [2005, 360],
                [2005, 340],
            ]),
            module(1, [
                [5, 10600000],
                [1005, 911],
            ]),
            module(0, [
                [5, 18034350],
                [2005, 55],
            ]),
        ],
    }
    assert.equal(heroBattleLimits(pet).hp, 5102)
    assert.equal(heroBattleLimits(hero).hp, 4598)
    const split = {
        modules: [
            module(0, [
                [5, 10005500],
                [6, 90],
            ]),
            module(1, [
                [5, 5500],
                [1005, 1000],
            ]),
        ],
    }
    assert.deepEqual(heroBattleLimits(split), { hp: 1101, sp: 90 })
})

test('10006 inherited attack uses the whole base for the level-nine 500258 observation', () => {
    const tables = new Tables(configuration().tables),
        state = seedPlayer(tables, 1, 'inherit-attack')
    const pet = petData(tables, 500258, '144115192370823169', 0, 1001, () => 0)
    Object.assign(pet, { favor_lv: 9, hero_id: '1' })
    const owner = {
        hero_guid: '1',
        modules: [
            {
                module_type: 0,
                sub_modules: [
                    {
                        sub_module_id: 0,
                        attrs: {
                            attrs: [
                                { attr_id: 1, attr_val: '3026444' },
                                { attr_id: 1, attr_val: '450000' },
                                { attr_id: 2001, attr_val: '36' },
                            ],
                        },
                    },
                ],
            },
        ],
    }
    const atk = (heroes) =>
        Number(
            petModules(tables, state, pet, heroes)
                .modules.find((m) => m.module_type === 4)
                .sub_modules[0].attrs.attrs.find((a) => a.attr_id === 2001)?.attr_val ?? 0,
        )
    // 20261215214826:108. Of 80 extra ATK, the other 16 come from the handbook.
    assert.equal(atk([owner]) - atk([]), 64)
})

test('official level-six favor adds 12 ATK and 55 HP exactly once to hero module 0', () => {
    const tables = new Tables(configuration().tables),
        state = seedPlayer(tables, 1, 'favor-six')
    // 20261215214826:79,98. Use the recorded level and rank with no pending runes.
    const h = { ...heroData(108002, 1), hero_lv: 52, hero_rank: 2, rune_ids: [0, 0, 0, 0, 0] }
    const base = heroModules(tables, state, h, true)
    const upgraded = heroModules(tables, state, { ...h, favorability_lv: 6 }, true)
    const values = attrs(upgraded)
    assert.equal(values.get(1), 3567548)
    assert.equal(values.get(5), 18034350)
    assert.equal(values.get(2001), 12)
    assert.equal(values.get(2005), 55)
    assert.equal(heroBattleLimits(upgraded).hp - heroBattleLimits(base).hp, 55)
    assert.deepEqual(heroModules(tables, state, h, true), base)
    assert(!attrs(base).has(2001))
    assert(!attrs(base).has(2005))
})

test('6216 level-up publishes favor attributes and inherited pet stats before reward, without healing or replay', (t) => {
    const f = achievementFixture('favor-topic-attr')
    t.after(() => f.store.close())
    let guid, petGuid, story
    f.store.transact(f.session.id, 0, (s) => {
        s.player.basic_info.lv = 30
        s.tasks = []
        s.taskRecords = [{ task_id: 106010, count: 1, time: 1 }]
        fundCurrentCombatActors(f.tables, s, { heroes: [108002], pet: true })
        const hero = s.player.heros_info.heros.find((h) => h.conf_id === 108002),
            pet = s.pets[0]
        guid = hero.guid
        petGuid = pet.guid
        hero.pet_id = petGuid
        pet.hero_id = guid
        hero.favorability_lv = 2
        hero.favorability_exp = 2999
        story = dormTopics(f.tables, s, 1800000000, () => 0).storys.find((x) => x.heor_id === 108002)
    })
    f.call('EnterHome', { creator_id: f.session.id })
    const hp = () => f.state().player.heros_info.battle_infos.find((h) => h.hero_id === guid).hp
    const before = hp()
    const claim = () => f.call('HomeHeroStoryReward', { storys: story })
    const packets = claim()
    assert(packets.findIndex((p) => p.id === 10006) < packets.findIndex((p) => p.id === 6216))
    const sync = actors(f, packets)
    assert.deepEqual(
        sync.map((r) => r.hero_guid),
        [guid, petGuid],
    )
    assert.equal(attrs(sync[0]).get(2005), 55)
    assert.equal(hp(), before)
    assert.deepEqual(actors(f, claim()), [])
})

test('material chest favor crosses a stat threshold for the admitted hero', (t) => {
    const f = materialServerFixture('favor-material-attr', { layoutVersion: 5 })
    t.after(() => f.close())
    let guid
    f.store.transact(f.state().player.basic_info.id, 1800000000, (s) => {
        fundCurrentCombatActors(f.tables, s, { heroes: [108001] })
        const actor = s.player.heros_info.heros.find((h) => h.conf_id === 108001)
        guid = actor.guid
        const m = s.player.group_mgrs.find((g) => g.type === 1),
            g = m.groups.find((g) => g.id === m.cur_group)
        g.heros = [
            { hero_id: g.control, pet_id: '0' },
            { hero_id: guid, pet_id: '0' },
        ]
        actor.favorability_lv = 2
        actor.favorability_exp = 2999
    })
    f.begin(30101)
    f.win()
    const packets = f.call('StaminaBoxGet', { box_id: f.chest().id, times: 1 })
    const actor = f.state().player.heros_info.heros.find((h) => h.guid === guid)
    assert.equal(actor.favorability_lv, 3)
    assert.equal(attrs(actors(f, packets).find((h) => h.hero_guid === guid)).get(2005), 55)
})
