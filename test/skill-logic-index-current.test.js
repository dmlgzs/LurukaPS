import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { readySkillSnapshot } from '../src/dungeon-entry-cooldowns.js'
import { arenaSkillLogic } from '../src/kibo-arena-attributes.js'
import { arenaPetAIProfile } from '../src/npc-kibo-pet-ai.js'
import { effectGeneSkills } from '../src/pet-dna-skills.js'
import { ErrorCode } from '../src/error-codes.js'
import { skillLogicIndex } from '../src/skill-logic-index.js'

test('skill logic uses one source scan for entry, combat, NPC duel and pet DNA', () => {
    const tables = new Tables(configuration().tables)
    const rows = tables.get('skillsub_logic')
    let reads = 0
    tables.cache.set(
        'skillsub_logic',
        new Proxy(rows, {
            get(target, key) {
                if (typeof key === 'string' && /^\d+$/.test(key)) reads++
                return target[key]
            },
        }),
    )
    const skillId = 19900114
    assert.equal(readySkillSnapshot(tables, '1', new Set([skillId])).skill_info[0].segment, 3)
    assert.equal(arenaSkillLogic(tables, skillId).coolDown, 1000)
    assert(arenaPetAIProfile(tables, 500001))
    assert.deepEqual(effectGeneSkills(tables, { gene_infos: [] }), [])
    assert.equal(reads, rows.length)
    assert.equal(skillLogicIndex(tables).set, undefined)
})

test('skill logic keeps duplicate validation for strict consumers after a combat lookup', () => {
    const rows = [
        { skillId: 1, coolDown: 50 },
        { skillId: 1, coolDown: 250 },
    ]
    const bad = { get: () => rows }
    assert.equal(arenaSkillLogic(bad, 1), rows[1])
    assert.throws(() => skillLogicIndex(bad, 'invalid logic'), { code: ErrorCode.GameConfig })
    const good = { get: () => [rows[0]] }
    assert.equal(skillLogicIndex(good, 'invalid logic').get(1), rows[0])
})
