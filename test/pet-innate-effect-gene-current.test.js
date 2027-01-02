import test from 'node:test'
import assert from 'node:assert/strict'
import { mutationFixture, mutationTestGuid, prepareMutationTestGenes } from './pet-mutation-fixture.js'
import { petData } from '../src/pets.js'
import { geneStartupSkills } from '../src/pet-dna-skills.js'
import { petGeneProjection } from '../src/pet-gene-projection.js'
import { mutationCatalog } from '../src/pet-mutation-catalog.js'

const innateGenes = (row) =>
    String(row.petTalentDna ?? '')
        .split('|')
        .filter(Boolean)
        .map((token) => Number(token.split('#')[0]))
        .filter((id) => id > 0)

test('every gene runs as an effect unless it is a number, whatever its skill type', () => {
    const f = mutationFixture('innate-effect-genes')
    try {
        const { tables } = f,
            catalog = mutationCatalog(tables)
        for (const { id } of tables.get('pet_dna')) {
            const { skillType } = tables.find('skill', id)
            assert.equal(petGeneProjection(tables, id).mode === 'effect', skillType !== 2, `gene ${id}`)
        }
        let checked = 0
        for (const row of tables.get('pet'))
            for (const id of innateGenes(row)) {
                if (!tables.find('pet_dna', id)) continue
                checked++
                assert.equal(catalog.definition(id).id, id)
                const started = geneStartupSkills(
                    tables,
                    { guid: '1', lv: 100, gene_infos: [{ pos: 1, gene_id: id, gene_lv: 1 }] },
                    { includeNumeric: true },
                )
                assert.deepEqual(
                    started.map((skill) => skill.skill_id),
                    [id],
                    `pet ${row.id}`,
                )
            }
        assert(checked > 0)
    } finally {
        f.close()
    }
})

test('a pet with an innate effect outside skill type 1 logs in with the skill and can mutate', (t) => {
    const f = mutationFixture('innate-effect-pet')
    try {
        const { tables } = f,
            row = tables
                .get('pet')
                .find((pet) =>
                    innateGenes(pet).some((id) => ![undefined, 1, 2].includes(tables.find('skill', id)?.skillType)),
                )
        if (!row) return t.skip('The loaded tables have no such pet')
        const gene = innateGenes(row).find((id) => ![1, 2].includes(tables.find('skill', id).skillType))
        f.edit((s) => {
            const pet = petData(tables, row.id, mutationTestGuid, 2001, 1001, () => 0)
            pet.gene_infos = [{ pos: 1, gene_id: gene, gene_lv: 1 }]
            prepareMutationTestGenes(tables, pet, 1, 3)
            pet.is_lock = false
            s.pets = [...s.pets.filter((old) => old.guid !== mutationTestGuid), pet]
            s.petRevision = (s.petRevision ?? 0) + 1
        })
        const entry = f.protocol.byId.get(10006),
            skills = f
                .login()
                .filter((packet) => packet.id === 10006)
                .flatMap((packet) => f.protocol.decode(entry.rsp, packet.payload).heros)
                .filter((unit) => unit.hero_guid === mutationTestGuid)
                .flatMap((unit) => unit.modules)
                .flatMap((module) => module.sub_modules ?? [])
                .flatMap((module) => module.skills?.skills ?? [])
        assert(skills.some((skill) => skill.skill_id === gene))
        f.generate()
        const { gene_infos, mutation_times } = f.target()
        assert.equal(mutation_times, 2)
        assert.equal(gene_infos[0].gene_id, gene)
        assert.equal(gene_infos.length, 2)
    } finally {
        f.close()
    }
})
