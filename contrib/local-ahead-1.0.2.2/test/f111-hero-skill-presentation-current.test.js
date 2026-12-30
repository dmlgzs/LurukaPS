import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { Protocol } from '../src/protocol.js'
import { heroPublishedSkills } from '../src/battle.js'
import { heroSystemSkillLevels } from '../src/hero-equipment.js'
import { playerDataWire } from '../src/player-data-wire.js'
import { AdminAssets } from '../src/admin-assets.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    protocol = new Protocol(cfg.base)
const actor = () => ({
    guid: '111',
    conf_id: 101010,
    hero_lv: 30,
    hero_rank: 3,
    rune_ids: [11, 0, 0, 16, 0],
    system_skill_levels: [1, 1, 1, 1, 1, 1],
})
// Base levels saved in the player row plus the rank-3 rune skill bonuses.
const expected = [3, 3, 1, 2, 1, 1]

test('shared final skill levels equal saved base levels plus rune bonuses and drive battle skills', () => {
    const hero = actor(),
        saved = structuredClone(hero.system_skill_levels)
    assert.deepEqual(heroSystemSkillLevels(tables, hero), expected)
    assert.deepEqual(hero.system_skill_levels, saved, 'Calculation never rewrites the saved base levels')
    const published = heroPublishedSkills(tables, {}, hero)
    const system = tables.find('hero', hero.conf_id).skillSystem.split('|').map(Number)
    for (const [slot, id] of system.entries()) {
        const row = published.find((skill) => skill.skill_id === id)
        assert.equal(row?.skill_lv, expected[slot], `battle skill ${id} uses the final level`)
    }
})

test('PlayerData wire projects final skill levels without touching saved base levels or snapshot actors', () => {
    const hero = actor(),
        player = { heros_info: { heros: [hero], battle_infos: [] } },
        saved = structuredClone(player)
    for (const schema of ['cs.PlayerData', 'cs.SCEnterGame', 'cs.SCCreatePlayer']) {
        const wrapped = schema === 'cs.PlayerData' ? player : { data: player }
        for (let count = 0; count < 2; count++) {
            const projected = playerDataWire(schema, wrapped, { tables, protocol })
            assert.deepEqual((projected.data ?? projected).heros_info.heros[0].system_skill_levels, expected)
            assert.deepEqual(player, saved)
        }
    }
    const wire = protocol.encode('cs.PlayerData', playerDataWire('cs.PlayerData', player, { tables, protocol }))
    assert.deepEqual(
        protocol.decode('cs.PlayerData', wire).heros_info.heros[0].system_skill_levels,
        expected,
        'The projected levels survive the real client schema round trip',
    )
    const sparse = { heros_info: { heros: [{ guid: hero.guid }] } }
    assert.equal(playerDataWire('cs.PlayerData', sparse, { tables, protocol }), sparse)
    for (const marker of [{ trail: true }, { type: 2 }, { abyss: true }]) {
        const snapshot = { heros_info: { heros: [{ ...hero, ...marker }] } }
        assert.equal(playerDataWire('cs.PlayerData', snapshot, { tables, protocol }), snapshot)
    }
    const untouched = { heros_info: { heros: [{ ...hero, hero_rank: 1, rune_ids: [0, 0, 0, 0, 0] }] } }
    assert.equal(playerDataWire('cs.PlayerData', untouched, { tables, protocol }), untouched)
    const unrelated = { heros_info: { heros: [hero] } }
    assert.equal(playerDataWire('cs.UnrelatedActor', unrelated, { tables, protocol }), unrelated)
})

test('GM shows editable base levels next to read-only rune bonus and final levels', () => {
    const hero = actor(),
        assets = new AdminAssets({ game: { tables } }),
        state = {
            player: {
                basic_info: { lv: 60, sex: 1 },
                heros_info: { heros: [hero], battle_infos: [] },
                sbag_infos: { items: [] },
            },
            pets: [],
        },
        before = structuredClone(state)
    const detail = assets.detail(state, 'heroes', hero.guid)
    assert.deepEqual(
        detail.skillLevels.map((skill) => skill.baseLevel),
        [1, 1, 1, 1, 1, 1],
    )
    assert.deepEqual(
        detail.skillLevels.map((skill) => skill.runeBonus),
        [2, 2, 0, 1, 0, 0],
    )
    assert.deepEqual(
        detail.skillLevels.map((skill) => skill.effectiveLevel),
        expected,
    )
    assert.equal(detail.skillLevels[0].name, tables.find('skill', 10101001)?.name)
    assert(detail.fields.find((field) => field.key === 'skill1').label.includes('基础'))
    assert(detail.note.includes('星赐'))
    assert.deepEqual(state, before, 'Reading the detail must not mutate the player')
})
