import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { heroSkillUpgrade } from '../src/hero-skill-upgrades.js'
import { ErrorCode } from '../src/error-codes.js'

const cfg = configuration(),
    tables = new Tables(cfg.tables),
    rows = tables.get('skill_level'),
    levels = (sid) => [...new Set(rows.filter((r) => r.skillId === sid).map((r) => r.level))].sort((a, b) => a - b)

function fakeTables(levelRows) {
    return {
        get: (name) => (name === 'skill_level' ? levelRows : tables.get(name)),
        find: (name, id) => (name === 'hero' && id === 1 ? { id: 1, skillSystem: '501008' } : tables.find(name, id)),
    }
}

test('501008 has no level 2 in the client export but level 2 exists in skillsub_ele_value', () => {
    assert.deepEqual(levels(501008), [1, 3, 4, 5])
    const sev = tables.get('skillsub_ele_value').filter((r) => r.skillId === 501008)
    assert.deepEqual([...new Set(sev.map((r) => r.level))].sort((a, b) => a - b), [1, 2, 3, 4, 5])
})

test('server sources have no direct 501008 reference to index a level array', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')
    const hits = []
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(file)
            else if (entry.name.endsWith('.js') && fs.readFileSync(file, 'utf8').includes('501008')) hits.push(file)
        }
    }
    walk(root)
    assert.deepEqual(hits, [])
})

test('a missing next skill level is an explicit GameConfig error, never a crash or a silent level', () => {
    assert.throws(
        () => heroSkillUpgrade(fakeTables(rows), { conf_id: 1, hero_lv: 1, hero_rank: 0, system_skill_levels: [1] }, 0),
        (error) =>
            error.code === ErrorCode.GameConfig && /Next hero skill level configuration unavailable/.test(error.message),
    )
    // Reverse: supplying the absent level removes exactly that verdict.
    const withTwo = [...rows, { skillId: 501008, level: 2, canUp: 1, heroLevel: 0, heroRank: 0 }]
    let reverse = null
    try {
        heroSkillUpgrade(fakeTables(withTwo), { conf_id: 1, hero_lv: 1, hero_rank: 0, system_skill_levels: [1] }, 0)
    } catch (error) {
        reverse = error
    }
    assert(!reverse || !/Next hero skill level configuration unavailable/.test(reverse.message))
})
