import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { compareSkillPriority, skillPriorities, skillPriority } from '../src/skill-priority.js'

function fakeTables(skills, priorities) {
    const data = { skill: skills, skill_priority: priorities }
    return { get: (name) => data[name] }
}

test('skill priority mirrors the native table lookup with a default of 1', () => {
    const tables = fakeTables(
        [{ id: 10 }, { id: 11 }],
        [
            { skillId: 10, priority: 2 },
            { skillId: 11, priority: 0 },
        ],
    )
    assert.equal(skillPriority(tables, 10), 2)
    assert.equal(skillPriority(tables, 11), 0)
    assert.equal(skillPriority(tables, 99), 1)
    assert.ok(compareSkillPriority(tables, 11, 10, () => {}) < 0)
})

test('dangling and malformed rows are filtered with diagnostics instead of throwing', () => {
    const problems = []
    const tables = fakeTables(
        [{ id: 10 }],
        [
            { skillId: 10, priority: 2 },
            { skillId: 520022, priority: 1 },
            { skillId: 0, priority: 1 },
            { skillId: 12, priority: 'x' },
        ],
    )
    const priorities = skillPriorities(tables, (problem) => problems.push(problem))
    assert.deepEqual([...priorities], [[10, 2]])
    assert.ok(problems.includes('dangling-skill-priority:520022'))
    assert.ok(problems.some((problem) => problem.startsWith('invalid-skill-priority-row:0')))
})

test('real client export: the six dangling skill ids are dropped, never thrown', () => {
    const tables = new Tables(configuration().tables)
    const problems = []
    const priorities = skillPriorities(tables, (problem) => problems.push(problem))
    for (const id of [520022, 520049, 520052, 520080, 520083, 520088]) {
        assert.ok(!priorities.has(id), `dangling ${id} must not be ordered`)
        assert.ok(problems.includes(`dangling-skill-priority:${id}`))
    }
})
