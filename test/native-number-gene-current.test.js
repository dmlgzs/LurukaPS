import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { Tables } from '../src/player.js'
import { petGrade } from '../src/pets.js'
import { petGeneProjection, isElementBackedGene } from '../src/pet-gene-projection.js'
import { elementGeneSkills, effectGeneSkills } from '../src/pet-dna-skills.js'
import { numericGeneAttributes } from '../src/pet-gene-numeric.js'
import { mutationCatalog, mutationProofCatalog, mutationSlotDomain } from '../src/pet-mutation-catalog.js'
import { registerPetMutations } from '../src/handlers/pet-mutation.js'
import { mutationPolicy } from '../src/pet-mutation-policy.js'
import { ErrorCode } from '../src/error-codes.js'

test('current native number genes keep their type and emit proven slot0 startup through a private mutation, while live gates stay closed', () => {
    const f = petModelFixture('native-number-gene-current'),
        { tables } = f,
        use = f.protocol.byName.get('CSProtoUseMutationTimes'),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id)
    let guid
    const pet = () => f.state().pets.find((p) => p.guid === guid)
    try {
        assert.equal(mutationPolicy().runtimeEnabled, false)
        assert.equal(f.game.handlers.has(use.id), false)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.player.basic_info.lv = 30
            guid = grantRewards(tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }]).find(
                (r) => r.itemtype === 5,
            ).guid
            const p = s.pets.find((p) => p.guid === guid)
            p.gene_infos = p.gene_infos.slice(0, 1)
            p.gene_state = 1
            p.mutation_times = 1
            p.ur_pos = 0
            p.grade = petGrade(tables, p)
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const catalogue = mutationCatalog(tables),
            proof = mutationProofCatalog(tables),
            domain = mutationSlotDomain(catalogue, pet(), pet().gene_infos, 2),
            group = domain.groups.find((g) => g.choices.some((c) => isElementBackedGene(tables, c.dna))),
            candidate = group.choices.find((c) => isElementBackedGene(tables, c.dna)),
            projection = petGeneProjection(tables, candidate.dna),
            qualityRoll = domain.groups.slice(0, domain.groups.indexOf(group)).reduce((n, r) => n + r.weight, 0),
            geneRoll = group.choices.slice(0, group.choices.indexOf(candidate)).reduce((n, r) => n + r.weight, 0)
        assert.equal(catalogue.fingerprint, proof.fingerprint)
        assert.equal(catalogue.definition(candidate.dna).skillType, 2)
        assert.equal(projection.mode, 'element')
        assert(projection.program.elements.length > 0)
        assert(!tables.find('skillsub_attrup', candidate.dna))
        const numericBefore = [...numericGeneAttributes(tables, pet())],
            rolls = [qualityRoll, geneRoll],
            draws = []
        registerPetMutations(
            (name, handler) => {
                const entry = f.protocol.byName.get('CSProto' + name)
                assert(!f.game.handlers.has(entry.id))
                f.game.handlers.set(entry.id, (c, r) =>
                    handler(
                        {
                            ...c,
                            randomInt: (limit) => {
                                const value = rolls.shift()
                                assert(Number.isInteger(value) && value >= 0 && value < limit)
                                draws.push({ limit, value })
                                return value
                            },
                        },
                        r,
                    ),
                )
            },
            tables,
            { privateEnabled: true },
        )
        const packets = f.call('UseMutationTimes', { pet_guid: guid })
        assert.equal(draws.length, 2)
        assert.equal(rolls.length, 0)
        assert.equal(pet().mutation_times, 0)
        assert.equal(pet().gene_infos[1].gene_id, candidate.dna)
        assert.equal(tables.find('skill', candidate.dna).skillType, 2)
        assert(!effectGeneSkills(tables, pet()).some((r) => r.skill_id === candidate.dna))
        assert.deepEqual(elementGeneSkills(tables, pet()), [projection.descriptor])
        assert.deepEqual(
            [...numericGeneAttributes(tables, pet())],
            numericBefore,
            'native elements are not invented flat attrs',
        )
        const attrSync = packets
                .filter((p) => p.id === 10006)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros),
            attributes = attrSync.find((r) => r.hero_guid === guid),
            native = attributes.modules
                .find((m) => m.module_type === 5)
                .sub_modules.flatMap((s) => s.skills?.skills ?? [])
                .find((s) => s.skill_id === candidate.dna)
        const expected = f.protocol.decode(
            'cs.UnitSkillInfo',
            f.protocol.encode('cs.UnitSkillInfo', projection.descriptor),
        )
        assert.deepEqual(native, expected)
        assert(!packets.some((p) => p.id === 10800), 'no cooldown reset is used as a skill reconciliation substitute')
        assert.deepEqual(JSON.parse(disk().state).pets.find((p) => p.guid === guid).gene_infos, pet().gene_infos)
        const fruit = tables
            .get('pet_feed_item')
            .find((r) => r.type === 3 && r.dnaParam !== candidate.dna && isElementBackedGene(tables, r.dnaParam))
        assert(fruit)
        f.store.transact(f.session.id, 0, (s) =>
            grantRewards(tables, s, [{ itemtype: 3, itemid: fruit.id, itemnum: 1 }]),
        )
        const beforeFruit = structuredClone(f.state()),
            beforeFruitDisk = disk()
        assert.throws(
            () => f.call('UseGeneFruitReq', { pet_id: guid, item_id: fruit.id, slot_pos: 0 }),
            (e) => e.code === ErrorCode.FunctionClosed,
        )
        assert.deepEqual(f.state(), beforeFruit)
        assert.deepEqual(disk(), beforeFruitDisk)
        const saved = structuredClone(pet().gene_infos)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(pet().gene_infos, saved)
        const legacy = structuredClone(pet())
        legacy.gene_infos[1].gene_lv = 2
        assert.deepEqual(elementGeneSkills(tables, legacy), [])
        assert.equal(legacy.gene_infos[1].gene_lv, 2)
        const changed = new Tables(tables.dir),
            formula = projection.program.elements[0].formula
        changed.cache.set(
            'element_formula',
            tables.get('element_formula').map((r) => (r.id === formula.id ? { ...r, functionOutput: 'A/10001' } : r)),
        )
        assert.throws(
            () => mutationCatalog(changed),
            (e) => e.code === ErrorCode.GeneConfIsNull,
            'unproven model changes reject the domain rather than trimming its candidates',
        )
        assert.equal(mutationPolicy().runtimeEnabled, false)
    } finally {
        f.store.close()
    }
})
