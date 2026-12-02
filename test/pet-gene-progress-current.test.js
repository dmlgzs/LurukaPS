import test from 'node:test'
import assert from 'node:assert/strict'
import { petModelFixture } from './pet-model-fixture.js'
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { grantRewards } from '../src/rewards.js'
import { petGrade } from '../src/pets.js'
import { permanentPetGuid } from '../src/pet-guid.js'
import { journeyModel, observeJourney } from '../src/journey.js'
import { achievementCatalogue, achievementSnapshot } from '../src/achievements.js'
import { petGeneProgressValue } from '../src/pet-gene-progress.js'

test('current gene fruit append and replacements update owned per-pet gene goals atomically with exact rarity and canonical ownership', () => {
    const f = petModelFixture('pet-gene-progress-current'),
        { tables } = f,
        foods = [
            ...new Map(
                tables
                    .get('pet_feed_item')
                    .filter((r) => r.type === 3)
                    .map((r) => [r.dnaParam, r]),
            ).values(),
        ],
        purple = foods.filter((r) => tables.find('pet_dna', r.dnaParam)?.rarity === 4),
        gold = foods.filter((r) => tables.find('pet_dna', r.dnaParam)?.rarity === 5),
        raw = (quality, n, s = f.state(), facts) => petGeneProgressValue(tables, s, [15044, quality, n, 1], facts),
        disk = () => f.store.db.prepare('SELECT revision,state FROM players WHERE account_id=?').get(f.session.id),
        decode = (p) => f.protocol.decode(f.protocol.byId.get(p.id).rsp, p.payload)
    let guid
    const pet = () => f.state().pets.find((p) => p.guid === guid)
    try {
        assert([4060406, 4060407, 4060408].every((id) => journeyModel(tables).byTarget.get(id).supported))
        assert([4020030, 4020031].every((id) => achievementCatalogue(tables).rules.get(id).supported))
        assert(purple.length >= 8 && gold.length >= 8)
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(tables, s)
            s.player.basic_info.lv = 30
            const rewards = grantRewards(tables, s, [{ itemtype: 5, itemid: 500001, itemnum: 1 }])
            guid = rewards.find((r) => r.itemtype === 5).guid
            const p = s.pets.find((p) => p.guid === guid),
                base = p.gene_infos[0]
            assert(base)
            const ids = [base.gene_id],
                need = 3 - Number(tables.find('pet_dna', base.gene_id).rarity === 4)
            ids.push(
                ...purple
                    .filter((r) => r.dnaParam !== base.gene_id)
                    .slice(0, need)
                    .map((r) => r.dnaParam),
            )
            for (const r of foods.filter((r) => tables.find('pet_dna', r.dnaParam)?.rarity !== 4)) {
                if (ids.length === 7) break
                if (!ids.includes(r.dnaParam)) ids.push(r.dnaParam)
            }
            assert.equal(ids.length, 7)
            p.gene_infos = ids.map((gene_id, i) => ({ pos: i + 1, gene_id, gene_lv: 1 }))
            p.gene_state = 4
            p.ur_pos = 0
            p.grade = petGrade(tables, p)
            grantRewards(
                tables,
                s,
                purple.map((r) => ({ itemtype: 3, itemid: r.id, itemnum: 1 })),
            )
        })
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        assert.equal(raw(0, 8), 0)
        assert.equal(raw(4, 4), 0)
        const available = () => purple.find((r) => !pet().gene_infos.some((g) => g.gene_id === r.dnaParam)),
            feed = (fruit, pos = 0) => f.call('UseGeneFruitReq', { pet_id: guid, item_id: fruit.id, slot_pos: pos }),
            fruit = available(),
            before = structuredClone(f.state()),
            beforeDisk = disk(),
            publish = f.game.packet
        try {
            f.game.packet = function (name, data, ...args) {
                if (name === 'SCProtoJourneySync') throw Error('pet-gene-progress-encode')
                return publish.call(this, name, data, ...args)
            }
            assert.throws(() => feed(fruit), /pet-gene-progress-encode/)
        } finally {
            f.game.packet = publish
        }
        assert.deepEqual(f.state(), before)
        assert.deepEqual(disk(), beforeDisk)
        const first = feed(fruit),
            journey = first.find((p) => p.id === 11880),
            petSync = f.protocol.byName.get('CSProtoPetInfoSync').id,
            ack = f.protocol.byName.get('CSProtoUseGeneFruitReq').id
        assert.equal(pet().gene_infos.length, 8)
        assert.equal(raw(0, 8), 1)
        assert.equal(raw(4, 4), 1)
        assert.equal(decode(journey).journey_target.find((r) => r.target_id === 4060406).target_reward_status, 1)
        assert.equal(decode(journey).journey_target.find((r) => r.target_id === 4060407).target_reward_status, 1)
        assert(first.findIndex((p) => p.id === petSync) < first.indexOf(journey))
        assert(first.indexOf(journey) < first.findIndex((p) => p.id === ack))
        for (let i = 0; i < 2; i++) {
            const replace = pet().gene_infos.find((g) => g.pos !== 1 && tables.find('pet_dna', g.gene_id).rarity !== 4)
            feed(available(), replace.pos)
        }
        assert.equal(raw(4, 6), 1)
        assert.equal(f.state().journey.targets[4060408].complete, true)
        const multi = structuredClone(f.state()),
            three = pet()
                .gene_infos.filter((g) => tables.find('pet_dna', g.gene_id).rarity === 4)
                .slice(0, 3)
        multi.pets = [200, 201].map((index) => ({
            ...structuredClone(pet()),
            guid: permanentPetGuid(f.session.id, index),
            gene_infos: structuredClone(three),
        }))
        assert.equal(raw(4, 4, multi), 0, 'three plus three on separate pets cannot satisfy four on one')
        const foreign = structuredClone(f.state())
        foreign.pets[0].guid = permanentPetGuid(f.session.id + 1, 1)
        assert.equal(raw(0, 8, foreign), 0)
        const trial = structuredClone(f.state())
        trial.trialGroup = { pets: [{ guid }] }
        assert.equal(raw(0, 8, trial), 0)
        const duplicate = structuredClone(f.state())
        duplicate.pets[0].gene_infos[1].pos = duplicate.pets[0].gene_infos[0].pos
        assert.equal(raw(0, 8, duplicate), 0)
        const color = (list) => {
                const s = structuredClone(f.state())
                s.pets[0].gene_infos = list.slice(0, 8).map((r, i) => ({ pos: i + 1, gene_id: r.dnaParam, gene_lv: 1 }))
                return s
            },
            allPurple = color(purple),
            allGold = color(gold)
        const facts = new Map()
        assert.equal(raw(0, 8, allGold, facts), 1)
        assert.equal(raw(4, 8, allGold, facts), 0)
        assert.equal(raw(5, 8, allGold, facts), 1)
        const pWire = achievementSnapshot(tables, allPurple, 1800000000).achievements.find((r) => r.id === 4020030),
            gWire = achievementSnapshot(tables, allGold, 1800000000).achievements.find((r) => r.id === 4020031)
        assert.deepEqual(pWire.count, [1])
        assert(BigInt(pWire.finish_time) > 0n)
        assert.deepEqual(gWire.count, [1])
        assert(BigInt(gWire.finish_time) > 0n)
        const special = tables.get('pet_dna').find((r) => r.rarity === 6 && tables.find('skill', r.id))
        allGold.pets[0].gene_infos[7].gene_id = special.id
        assert.equal(raw(5, 8, allGold), 0, 'the separate rarity6 category is not silently treated as gold5')
        const receipt = structuredClone(f.state().journey.targets[4060408]),
            saved = structuredClone(pet().gene_infos),
            removed = structuredClone(f.state())
        removed.pets = []
        assert.equal(raw(0, 8, removed), 0)
        observeJourney(tables, removed, [15044], 1800000001)
        assert.deepEqual(removed.journey.targets[4060408], receipt)
        assert.deepEqual(JSON.parse(disk().state).pets.find((p) => p.guid === guid).gene_infos, saved)
        f.call('EnterGame', { open_id: f.name }, {})
        assert.deepEqual(pet().gene_infos, saved)
        assert.deepEqual(f.state().journey.targets[4060408], receipt)
    } finally {
        f.store.close()
    }
})
