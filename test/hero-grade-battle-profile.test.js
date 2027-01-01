import test from 'node:test'
import assert from 'node:assert/strict'
import { Tables, heroData, seedPlayer } from '../src/player.js'
import { configuration } from '../src/config.js'
import { heroModules, heroSkillSlotBindings } from '../src/battle.js'
import { heroSkillUpgrade } from '../src/hero-skill-upgrades.js'

test('activated grade switches template and executable skills without changing identity or learned levels', () => {
    const tables = new Tables(configuration().tables)
    // Model an alternate battle row with assets available in the baseline tables.
    const id = 199001
    const state = seedPlayer(tables, 1, 'grade-profile')
    const base = tables.find('hero', id)
    const find = tables.find.bind(tables)
    const config = { ...base, grade_up_id: 101003, grade_up_battleinfo_id: 19900200 }
    tables.find = (name, key) => (name === 'hero' && key === id ? config : find(name, key))
    tables.cache.set(
        'hero_grade',
        tables
            .get('hero_grade')
            .map((row) => (row.heroId === id ? { ...row, isGradeUp: Number(row.grade === 5) } : row)),
    )
    const hero = {
        ...heroData(id, 1, 1),
        hero_lv: 60,
        hero_rank: 4,
        hero_grade: 4,
        system_skill_levels: [3, 2, 1, 2, 1, 1],
    }
    const inspect = (h) => heroModules(tables, state, h, true).modules[0].sub_modules[0]
    const before = inspect(hero)
    const promoted = { ...hero, hero_grade: 6 }
    const after = inspect(promoted)
    const attack = (module) => module.skills.skills.find((s) => s.skill_slot === 1)
    assert.equal(attack(before).skill_id, 19900101)
    assert.equal(attack(after).skill_id, 19900201)
    assert.equal(attack(after).skill_lv, attack(before).skill_lv)
    assert.notDeepEqual(after.attrs, before.attrs)
    assert.deepEqual(heroSkillSlotBindings(tables, state, promoted).get(19900201), new Set([1]))
    assert.equal(heroSkillUpgrade(tables, promoted, 0).skill, 19900201)
    assert.equal(promoted.conf_id, id)
    assert.deepEqual(inspect(hero), before)
})
