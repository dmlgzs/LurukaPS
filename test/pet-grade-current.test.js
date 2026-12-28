import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { createPets, petGrade, previousPetGrade, createPetFromSpecimen } from '../src/pets.js'
import { inferredPetGrade } from '../src/pet-grade.js'
import { grantRewards } from '../src/rewards.js'
import { syncLinkPower } from '../src/currency.js'

// The same pet in 20261212054430, lines 3609, 3633, 3642 and 3651.
// Inputs are equivalent EXP materials, not a reconstruction of request bytes.
test('6509 updates the saved and displayed score before each level callback', () => {
    const f = petModelFixture('pet-grade-level')
    try {
        const guid = f.store.transact(f.session.id, 0, (s) => {
            s.player.basic_info.lv = 40
            syncLinkPower(f.tables, s)
            const [pet] = createPets(f.tables, s, 500399, 1, 1001, () => 0)
            Object.assign(pet, {
                lv: 11,
                exp: 95,
                grade: 9474,
                gene_state: 2,
                gene_infos: [532090, 533074, 533064, 532092].map((gene_id, i) => ({ pos: i + 1, gene_id, gene_lv: 1 })),
                comprehension: pet.comprehension.map((row) => {
                    const level = row.attr_id === 5 ? 7 : 5
                    const config = f.tables
                        .get('pet_talent_upgrade')
                        .find((r) => r.attrId === row.attr_id && r.level === level)
                    return { ...row, level, init_level: level, value: config.InterA, cur_exp: 0 }
                }),
            })
            grantRewards(f.tables, s, [
                { itemtype: 3, itemid: 402001, itemnum: 4 },
                { itemtype: 3, itemid: 402000, itemnum: 9 },
            ])
            return pet.guid
        })
        const pet = () => f.state().pets.find((row) => row.guid === guid)
        assert.equal(petGrade(f.tables, pet()), 9474)
        assert.equal(previousPetGrade(f.tables, pet()), 3264)
        assert.equal(petGrade(f.tables, { ...pet(), lv: 1 }), 9064)
        const feed = (amounts, lv, exp, grade) => {
            const packets = f.call('LvUpPet', {
                pet_id: guid,
                items: amounts.map(([item_id, item_num]) => ({ item_id, item_num })),
            })
            const at = packets.findIndex((p) => p.id === 6517)
            assert(at >= 0 && at < packets.findIndex((p) => p.id === 6509))
            const sync = f.protocol
                .decode('SCPetInfoSync', packets[at].payload)
                .pet_infos.pets.find((p) => p.guid === guid)
            for (const row of [sync, pet()]) assert.deepEqual([row.lv, row.exp, row.grade], [lv, exp, grade])
            assert.equal(petGrade(f.tables, pet()), grade)
        }
        feed([[402001, 2]], 17, 155, 9720)
        feed(
            [
                [402001, 2],
                [402000, 3],
            ],
            22,
            265,
            9925,
        )
        feed([[402000, 6]], 24, 135, 10007)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.equal(pet().grade, 10007)
    } finally {
        f.store.close()
    }
})

test('login revises only exact earlier estimates and keeps an existing capture preview usable', () => {
    const f = petModelFixture('pet-grade-migration')
    try {
        const [a, b] = f.store.transact(f.session.id, 0, (s) => {
            delete s.petGradeMigration
            const [a, b] = createPets(f.tables, s, 500072, 2, 1001, () => 0)
            Object.assign(a, {
                lv: 49,
                gene_state: 4,
                gene_infos: [532048, 533008, 533076, 533029, 533079, 533062, 533014, 533089].map((gene_id, i) => ({
                    pos: i + 1,
                    gene_id,
                    gene_lv: 1,
                })),
                comprehension: a.comprehension.map((row) => {
                    const level = [1, 7].includes(row.attr_id) ? 7 : 4
                    const config = f.tables
                        .get('pet_talent_upgrade')
                        .find((r) => r.attrId === row.attr_id && r.level === level)
                    return { ...row, level, init_level: level, value: config.InterA, cur_exp: 0 }
                }),
            })
            a.grade = previousPetGrade(f.tables, a)
            assert.notEqual(a.grade, 10442)
            b.grade = 12345
            const profile = { ...structuredClone(a), guid: '0', box_id: 0 }
            s.petCatchPreviews = { 123: { config_id: a.config_id, grade: a.grade, profile } }
            return [a.guid, b.guid]
        })
        const login = () => f.call('EnterGame', { open_id: f.name }, {})
        const prior = f.state()
        login()
        const saved = f.state()
        assert.equal(saved.petGradeMigration, 1)
        const changed = saved.pets.find((row) => row.guid === a)
        assert.equal(changed.grade, 10442)
        assert.equal(saved.pets.find((row) => row.guid === b).grade, 12345)
        assert.deepEqual(changed.gene_infos, prior.pets.find((row) => row.guid === a).gene_infos)
        const preview = saved.petCatchPreviews['123']
        assert.equal(preview.grade, 10442)
        assert.equal(preview.profile.grade, 10442)
        assert.equal(createPetFromSpecimen(f.tables, structuredClone(saved), preview.profile).grade, 10442)
        const low = { ...changed, comprehension: changed.comprehension.map((row) => ({ ...row, level: 1 })) }
        // 7994 base points, 0.95 stage factor, (6+1-4)/24 for two recommendations.
        assert.equal(petGrade(f.tables, low), 949)
        const noRecommendation = { ...changed, config_id: 500078 }
        assert.equal(inferredPetGrade(f.tables, noRecommendation), undefined)
        assert.equal(petGrade(f.tables, noRecommendation), previousPetGrade(f.tables, noRecommendation))
        f.store.transact(f.session.id, 0, (s) => {
            s.pets.find((row) => row.guid === a).grade = previousPetGrade(f.tables, changed)
        })
        login()
        assert.equal(
            f.state().pets.find((row) => row.guid === a).grade,
            previousPetGrade(f.tables, changed),
            'do not rescan on later logins',
        )
    } finally {
        f.store.close()
    }
})
