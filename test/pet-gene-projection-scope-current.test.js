import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { Tables } from '../src/player.js'
import { Game } from '../src/game.js'
import { grantRewards } from '../src/rewards.js'
import { petGrade } from '../src/pets.js'
import { petGeneProjection } from '../src/pet-gene-projection.js'
import { mutationCatalog } from '../src/pet-mutation-catalog.js'
import { mutationPolicy } from '../src/pet-mutation-policy.js'
import { ErrorCode } from '../src/error-codes.js'

test('known native gene cold sync survives an unrelated directory change while used bindings, formulae and whole mutation pools still validate', () => {
    const f = petModelFixture('gene-projection-reference-scope'),
        known = 533040,
        unrelated = 533042,
        projection = petGeneProjection(f.tables, known),
        changed = new Tables(f.tables.dir)
    let guid
    try {
        // Controlled source variation built from real current rows: the held
        // gene is unchanged, and only an unrelated catalogue row is removed.
        // No external table file, version label or asset program is modified.
        changed.cache.set(
            'pet_dna',
            f.tables.get('pet_dna').filter((r) => r.id !== unrelated),
        )
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            guid = grantRewards(f.tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }]).find(
                (r) => r.itemtype === 5,
            ).guid
            const p = s.pets.find((r) => r.guid === guid)
            // Trusted existing genome checkpoint, not a live mutation/feed.
            p.lv = 30
            p.gene_infos = [{ pos: 1, gene_id: known, gene_lv: 1 }]
            p.gene_state = 1
            p.ur_pos = 0
            p.grade = petGrade(f.tables, p)
        })
        const saved = structuredClone(f.state().pets.find((r) => r.guid === guid)),
            game = new Game(f.protocol, f.store, changed, { clock: () => 1800000000, rng: () => 0 }),
            entry = f.protocol.byName.get('CSProtoEnterGame'),
            packets = game.dispatch(
                {},
                { id: entry.id, seq: 900000, payload: f.protocol.encode(entry.req, { open_id: f.name }) },
            ),
            rows = packets
                .filter((p) => p.id === 10006)
                .flatMap((p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload).heros),
            actor = rows.find((r) => r.hero_guid === guid)
        assert(actor)
        const skills = actor.modules.find((m) => m.module_type === 5).sub_modules.flatMap((m) => m.skills?.skills ?? [])
        assert.deepEqual(
            skills.find((r) => r.skill_id === known),
            f.protocol.decode('cs.UnitSkillInfo', f.protocol.encode('cs.UnitSkillInfo', projection.descriptor)),
        )
        const after = f.state().pets.find((r) => r.guid === guid)
        assert.deepEqual(after.gene_infos, saved.gene_infos)
        assert.equal(after.grade, saved.grade)
        assert.equal(after.lv, saved.lv)
        assert.deepEqual(petGeneProjection(changed, known), projection)
        assert.throws(
            () => petGeneProjection(changed, unrelated),
            (e) => e.code === ErrorCode.GeneConfIsNull,
        )
        assert.throws(
            () => mutationCatalog(changed),
            (e) => e.code === ErrorCode.GameConfig,
            'a generation pool with a missing candidate remains invalid, never trimmed',
        )
        const badBinding = new Tables(f.tables.dir)
        badBinding.cache.set(
            'skill_level',
            f.tables
                .get('skill_level')
                .map((r) => (r.skillId === known && r.level === 1 ? { ...r, subSkillId: unrelated } : r)),
        )
        assert.throws(
            () => petGeneProjection(badBinding, known),
            (e) => e.code === ErrorCode.GeneConfIsNull,
        )
        const badFormula = new Tables(f.tables.dir),
            sibling = petGeneProjection(f.tables, 533809),
            otherFormula = sibling.program.elements.find(
                (r) => r.formula.id !== projection.program.elements[0].formula.id,
            ).formula
        badFormula.cache.set(
            'element_formula',
            f.tables
                .get('element_formula')
                .map((r) => (r.id === otherFormula.id ? { ...r, functionOutput: 'A/10001' } : r)),
        )
        assert.deepEqual(
            petGeneProjection(badFormula, known),
            projection,
            'only another program uses the changed formula',
        )
        assert.throws(
            () => petGeneProjection(badFormula, 533809),
            (e) => e.code === ErrorCode.GeneConfIsNull,
        )
        assert.equal(mutationPolicy().runtimeEnabled, false)
        assert.equal(game.handlers.has(f.protocol.byName.get('CSProtoUseMutationTimes').id), false)
        assert.equal(game.handlers.has(f.protocol.byName.get('CSProtoChoseMutation').id), false)
    } finally {
        f.store.close()
    }
})
