import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import { initialPetSkills } from '../src/skills.js'
import { petProfileSkills, petWorldSkills } from '../src/pet-world-skills.js'

test('5988/6517 and world skills follow retired fixed slots without rewriting a saved pet', () => {
    const tables = new Tables(configuration().tables)
    const legacy = {
        ...tables.find('pet', 500820),
        fixedSkillList: '501#507101|502#50004505|504#700105|505#700205|506#700305|602#500101|604#500102',
    }
    const updated = { ...legacy, fixedSkillList: legacy.fixedSkillList.replace('|604#500102', '') }
    const pet = { config_id: legacy.id, type: 1, inherent_skills: initialPetSkills(legacy) }
    const saved = structuredClone(pet)
    const view = (row) => ({ find: (table, id) => (table === 'pet' && id === row.id ? row : tables.find(table, id)) })
    for (const skills of [(source, p) => petProfileSkills(source, p).inherent_skills, petWorldSkills]) {
        const ids = (row, p = pet) =>
            skills(view(row), p)
                .filter((s) => [602, 604].includes(s.skill_slot))
                .map((s) => s.skill_id)
        assert.deepEqual(ids(updated), [500101])
        assert.deepEqual(ids(legacy), [500101, 500102])
        const other = structuredClone(pet)
        other.inherent_skills.find((s) => s.skill_slot === 604).skill_id = 123456
        assert.deepEqual(ids(updated, other), [500101, 123456])
    }
    assert.deepEqual(pet, saved)
})
