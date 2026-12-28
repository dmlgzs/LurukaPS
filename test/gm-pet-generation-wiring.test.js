import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'lurukaps-gm-generation-wiring-'))
const sourceConfig = fileURLToPath(new URL('../configs/pet-generation.json', import.meta.url))
const generationFile = path.join(artifacts, 'pet-generation.json')
fs.copyFileSync(sourceConfig, generationFile)
process.env.LURUKAPS_PET_GENERATION_FILE = generationFile
process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(artifacts, 'reward-source.jsonl')

const [
    { petGeneration },
    { birthGeneModel },
    { petGrade },
    { setupHatchWorker },
    { petModelFixture, modelCommand },
    { qualifyCurrentCombatWorld },
] = await Promise.all([
    import('../src/pet-generation-settings.js'),
    import('../src/pet-birth-genes.js'),
    import('../src/pets.js'),
    import('./hatching-workers-current-fixture.js'),
    import('./pet-model-fixture.js'),
    import('./combat-normal-current-fixture.js'),
])

function configure(overrides) {
    return petGeneration.save({ ...petGeneration.get(), ...overrides })
}

const flashToLevelNine = {
    wild: false,
    hatch: true,
    weights: [0, 0, 10000, 0, 0, 0],
    aptitude: 9,
    geneCount: 8,
    geneQuality: 5,
    scoreRolls: 10,
}

function assertTunedGenes(tables, pet, ruleId, expectedCount, minimumRarity) {
    const model = birthGeneModel(tables, tables.find('pet', pet.config_id), ruleId)
    assert.equal(pet.gene_infos.length, expectedCount)
    assert.equal(new Set(pet.gene_infos.map((row) => row.gene_id)).size, pet.gene_infos.length)
    const ordinary = pet.gene_infos.slice(model.innate.length)
    assert(ordinary.length > 0)
    for (const row of ordinary) assert(tables.find('pet_dna', row.gene_id).rarity >= minimumRarity)
    assert.equal(pet.grade, petGrade(tables, pet))
}

test('enabled GM hatch settings shape the real claimed pet, survive later config changes via the job snapshot, and can be switched off', () => {
    const f = setupHatchWorker('gm-generation-hatch-wiring')
    try {
        const generation = configure(flashToLevelNine)
        f.start(f.eggIds[0])
        let job = f.jobs()[0]
        assert.deepEqual(job.pet_generation, generation)
        assert.equal(job.aptitude_version, 1)

        const later = configure({
            hatch: false,
            wild: false,
            weights: [10000, 0, 0, 0, 0, 0],
            aptitude: 0,
            geneCount: 0,
            geneQuality: 0,
            scoreRolls: 1,
        })
        assert.notEqual(generation.revision, later.revision)
        const before = new Set(f.state().pets.map((pet) => pet.guid)),
            now = f.now()
        f.advance(Math.max(0, job.start + job.seconds - now))
        f.call('ProductFinish', { guid: f.build().guid, product_guids: [job.guid] })
        const pet = f.state().pets.find((row) => !before.has(row.guid))
        assert(pet, 'the configured hatch created a pet')
        const ruleId = f.tables.find('pet_egg', 20004001).petBuilderRuleId
        assert.equal(pet.special, 2)
        assert.equal(pet.color, 0)
        assert.equal(pet.colorful, 0)
        assert(pet.comprehension.every((row) => row.level === 9 && row.init_level === 9))
        assertTunedGenes(f.tables, pet, ruleId, 8, 5)

        const receipt = f.state().hatchReceipts[f.build().guid + ':' + f.eggIds[0]]
        assert.equal(receipt.appearance.generation_revision, generation.revision)
        assert.equal(receipt.appearance.final_special, 2)
        assert.deepEqual(receipt.appearance.weights, generation.weights)
        assert.deepEqual(receipt.aptitude_birth.comprehension, pet.comprehension)
        assert(receipt.flash_genes)

        f.start(f.eggIds[1])
        job = f.jobs()[0]
        assert.equal(job.eggGuid, f.eggIds[1])
        assert.equal(job.pet_generation, undefined)
    } finally {
        f.close()
    }
})

test('GM hatch distribution wins over a special hatch card appearance plan', () => {
    const f = setupHatchWorker('gm-generation-hatch-card-priority')
    try {
        configure({
            hatch: true,
            wild: false,
            weights: [10000, 0, 0, 0, 0, 0],
            aptitude: 0,
            geneCount: 0,
            geneQuality: 0,
            scoreRolls: 1,
        })
        f.grant([{ itemtype: 14, itemid: 30004005, itemnum: 1 }])
        const newEgg = f.state().petEggs.find((row) => row.configid === 30004005)
        assert(newEgg)
        const cardId = 1000091
        f.grant([{ itemtype: 3, itemid: cardId, itemnum: 2 }])
        f.call('SetEggCatchCard', { egg_guid: newEgg.guid, catch_card_id: cardId })
        f.call('HatchPetEgg', { build_guid: f.build().guid, egg_guid: newEgg.guid })
        const job = f.jobs().find((row) => row.eggGuid === newEgg.guid)
        assert(job?.pet_generation)
        assert.equal(job.hatch_card_version, 2)
        const before = new Set(f.state().pets.map((pet) => pet.guid)),
            now = f.now()
        f.advance(Math.max(0, job.start + job.seconds - now))
        f.call('ProductFinish', { guid: f.build().guid, product_guids: [job.guid] })
        const pet = f.state().pets.find((row) => !before.has(row.guid))
        assert(pet)
        assert.equal(pet.special, 0, 'the GM result must not be replaced by the card star appearance')
        assert.equal(pet.color, 0)
        assert.equal(pet.colorful, 0)
        const receipt = f.state().hatchReceipts[f.build().guid + ':' + newEgg.guid]
        assert.equal(receipt.appearance.generation_revision, job.pet_generation.revision)
    } finally {
        f.close()
    }
})

test('enabled GM wild settings shape preview and captured pet and remain sealed after later config changes', () => {
    const f = petModelFixture('gm-generation-wild-wiring'),
        cardId = 1000001,
        object = 200940,
        id = ((3n << 56n) | BigInt(object)).toString(),
        read = (name, packets) => {
            const entry = f.protocol.byName.get('CSProto' + name),
                packet = packets.find((row) => row.id === entry.id)
            assert(packet, name)
            return f.protocol.decode(entry.rsp, packet.payload)
        }
    try {
        const generation = configure({ ...flashToLevelNine, wild: true, hatch: false })
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('GMCommand', modelCommand('give', [3, cardId, 2]))
        const admit = () => {
            f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
            f.call('MapLoadFinish')
            const manager = f.state().player.group_mgrs.find((row) => row.type === 1),
                control = manager.groups.find((row) => row.id === manager.cur_group).control,
                pos = f.tables
                    .find('worldmap_100', object)
                    .position.split('|')
                    .map((value) => Math.round(Number(value) * 100))
            f.call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: control, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
                },
            })
            f.call('TryCreateWorldObj', { objs: [id] })
        }
        admit()
        const markedHabitats = Object.entries(f.state().worldObjects ?? {}).filter(
            ([key, row]) => key.startsWith('100:') && row.claims?.random_habitat?.pet_marker,
        )
        assert(markedHabitats.length > 0, 'newly declared random habitats carry the configured GM marker')
        for (const [, row] of markedHabitats) {
            assert.equal(row.claims.random_habitat.pet_marker.revision, generation.revision)
            assert.equal(row.expand_data.random_battle_group.special_type, 2)
        }
        f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id: 7 })
        let specimen = f.state().petCatchPreviews[id]
        assert(specimen?.profile)
        assert.equal(specimen.generation_revision, generation.revision)
        assert.equal(specimen.profile.special, 2)
        assert.equal(specimen.profile.color, 0)
        assert.equal(specimen.profile.colorful, 0)
        assert(specimen.profile.comprehension.every((row) => row.level === 9 && row.init_level === 9))
        const model = birthGeneModel(
            f.tables,
            f.tables.find('pet', specimen.config_id),
            specimen.gene_source.rule_id,
            specimen.gene_source.pool_ids,
        )
        assert.equal(specimen.profile.gene_infos.length, 8)
        const ordinary = specimen.profile.gene_infos.slice(model.innate.length)
        assert(ordinary.length > 0)
        for (const row of ordinary) assert(f.tables.find('pet_dna', row.gene_id).rarity >= 5)
        assert.equal(specimen.grade, petGrade(f.tables, specimen.profile))

        const sealed = structuredClone(specimen)
        configure({
            wild: true,
            hatch: false,
            weights: [10000, 0, 0, 0, 0, 0],
            aptitude: 0,
            geneCount: 0,
            geneQuality: 0,
            scoreRolls: 1,
        })
        f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id: 7 })
        assert.deepEqual(f.state().petCatchPreviews[id], sealed, 'an existing wild preview must stay sealed')

        f.call('GMCommand', modelCommand('catchalways', []))
        const key = read(
                'CatchPetCard',
                f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '1' }),
            ).catch_key,
            result = read(
                'CatchPet',
                f.call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 }),
            )
        assert.equal(result.success, true)
        const caught = f.state().pets.find((pet) => pet.guid === result.guid)
        assert(caught)
        assert.deepEqual(caught.gene_infos, sealed.gene_infos)
        assert.deepEqual(caught.comprehension, sealed.profile.comprehension)
        assert.equal(caught.special, sealed.profile.special)
        assert.equal(caught.grade, sealed.grade)
    } finally {
        f.store.close()
    }
})

test('GM wild appearance remains final when a special catch card is used', () => {
    const f = petModelFixture('gm-generation-wild-card-priority'),
        cardId = 1000091,
        object = 200940,
        id = ((3n << 56n) | BigInt(object)).toString(),
        read = (name, packets) => {
            const entry = f.protocol.byName.get('CSProto' + name),
                packet = packets.find((row) => row.id === entry.id)
            assert(packet, name)
            return f.protocol.decode(entry.rsp, packet.payload)
        }
    try {
        configure({
            wild: true,
            hatch: false,
            weights: [10000, 0, 0, 0, 0, 0],
            aptitude: 0,
            geneCount: 0,
            geneQuality: 0,
            scoreRolls: 1,
        })
        f.store.transact(f.session.id, 0, (s) => qualifyCurrentCombatWorld(f.tables, s))
        f.call('GMCommand', modelCommand('give', [3, cardId, 2]))
        f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
        f.call('MapLoadFinish')
        const manager = f.state().player.group_mgrs.find((row) => row.type === 1),
            control = manager.groups.find((row) => row.id === manager.cur_group).control,
            pos = f.tables
                .find('worldmap_100', object)
                .position.split('|')
                .map((value) => Math.round(Number(value) * 100))
        f.call('StateUpdate', {
            move_msg: {
                map_id: 100,
                move: [{ uuid: control, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
            },
        })
        f.call('TryCreateWorldObj', { objs: [id] })
        f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id: 7 })
        const preview = f.state().petCatchPreviews[id]
        assert(preview?.generation_revision)
        assert.equal(preview.profile.special, 0)
        f.call('GMCommand', modelCommand('catchalways', []))
        const key = read(
                'CatchPetCard',
                f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '1' }),
            ).catch_key,
            result = read(
                'CatchPet',
                f.call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 }),
            )
        assert.equal(result.success, true)
        const caught = f.state().pets.find((pet) => pet.guid === result.guid)
        assert(caught)
        assert.equal(caught.special, 0, 'the special card must not overwrite the configured wild result')
        assert.equal(caught.color, 0)
        assert.equal(caught.colorful, 0)
    } finally {
        f.store.close()
    }
})
