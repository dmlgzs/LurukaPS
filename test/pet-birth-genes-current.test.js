import test from 'node:test'

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configuration } from '../src/config.js'
import { Tables } from '../src/player.js'
import {
    initialPetTalents,
    initialPetLock,
    initialPetGenes,
    petData,
    customizedPetData,
    customizedPetRewardDefinition,
} from '../src/pets.js'
import { birthGeneModel, compatibleBirthGenes } from '../src/pet-birth-genes.js'
import { petModelFixture, modelCommand } from './pet-model-fixture.js'
test('LOCAL birth keeps every explicit home talent and locks only protected new pets', () => {
    const base = new Tables(configuration().tables)
    const tables = {
        get: (n) => base.get(n),
        find: (n, id) =>
            n === 'pet_customized' && id === 101
                ? { ...base.find(n, id), skillType: 0, homeTalent: '20010120|20010430' }
                : base.find(n, id),
    }
    const pet = customizedPetData(tables, 101)
    assert.deepEqual(pet.talent_id, [20010120, 20010430])
    assert.deepEqual(initialPetTalents(tables, 500001, pet.talent_id), pet.talent_id)
    assert.deepEqual(
        initialPetTalents(tables, 500001, [], (n) => n - 1),
        [20010230],
    )
    assert.equal(initialPetLock(tables, pet), false)
    assert.equal(initialPetLock(tables, { ...pet, special: 4 }), true)
    assert.equal(initialPetLock(tables, { ...pet, soul_link_level: String(4n << 32n) }), true)
})
import { qualifyCurrentCombatWorld } from './combat-normal-current-fixture.js'
import { petGrade } from '../src/pets.js'

test('current table birth counts, innate rarity and map pools drive weighted distinct genes instead of recommended or full slots', () => {
    const t = new Tables(configuration().tables),
        config = t.find('pet', 500022),
        wild = Number(t.get('game').find((r) => r.title === 'PET_WILD_DNA_POOL').value),
        low = birthGeneModel(t, config, wild, [1000]),
        high = birthGeneModel(t, config, wild, [1002]),
        smallest = initialPetGenes(t, config, wild, () => 0, [1000]),
        largest = initialPetGenes(t, config, wild, (n) => n - 1, [1000])
    assert.equal(smallest.length, 2)
    assert.equal(largest.length, 5)
    assert.notDeepEqual(smallest, largest)
    assert.equal(new Set(largest.map((r) => r.gene_id)).size, largest.length)
    assert.equal(largest.filter((r) => t.find('pet_dna', r.gene_id).talentDnaType === 1).length, 1)
    assert(compatibleBirthGenes(t, config, smallest, wild, [1000]))
    assert(compatibleBirthGenes(t, config, largest, wild, [1000]))
    assert.deepEqual(
        initialPetGenes(t, { ...config, dnaRecommend: '' }, wild, () => 0, [1000]),
        smallest,
    )
    const extra = high.ordinary.find((row) => row.rarity === 3 && !low.ordinary.some((r) => r.id === row.id))
    assert(extra, 'current high difficulty has genuine additional candidates')
    const quality3 = high.ordinary.filter((row) => row.rarity === 3),
        offset = quality3
            .slice(
                0,
                quality3.findIndex((r) => r.id === extra.id),
            )
            .reduce((n, r) => n + r.weight, 0),
        rolls = [0, 0, 0, 0, offset],
        selected = initialPetGenes(
            t,
            config,
            wild,
            (limit) => {
                const n = rolls.shift()
                assert(n >= 0 && n < limit)
                return n
            },
            [1002],
        )
    assert.equal(rolls.length, 0)
    assert.equal(selected[1].gene_id, extra.id)
    assert(!compatibleBirthGenes(t, config, selected, wild, [1000]))
    assert(compatibleBirthGenes(t, config, selected, wild, [1002]))
    assert(
        selected.slice(1).every((r) => t.find('pet_dna', r.gene_id).rarity >= 3),
        'removed low-quality buckets are not restored from lower difficulties',
    )
    const eggRule = 2009,
        egg = petData(t, config.id, '0', 0, eggRule, () => 0),
        eggModel = birthGeneModel(t, config, eggRule)
    assert.equal(egg.gene_infos.length, eggModel.counts[0].value + 1)
    const fixed = customizedPetData(t, 5002971),
        definition = customizedPetRewardDefinition(t, 5002971)
    assert.deepEqual(
        fixed.gene_infos.map((r) => r.gene_id),
        definition.fixedGenes,
    )
})

test('actual wild capture seals difficulty genes, upgrades invalid uncaught previews atomically and never rerolls owned full or empty genomes', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-birth-genes-')),
        previousLog = process.env.LURUKAPS_REWARD_SOURCE_LOG,
        f = petModelFixture('capture-birth-genes-current'),
        object = 200940,
        id = ((3n << 56n) | BigInt(object)).toString(),
        cardId = 1000001,
        read = (name, packets) => {
            const e = f.protocol.byName.get('CSProto' + name),
                p = packets.find((r) => r.id === e.id)
            assert(p, name)
            return f.protocol.decode(e.rsp, p.payload)
        },
        scan = () =>
            read(
                'SyncCatchPetInfo',
                f.call('GetCatchPetInfo', { tar_id: [id], day_weather: 1, reason: 1, pet_len_id: 7 }),
            ).pets[0],
        snapshot = () => ({
            state: structuredClone(f.state()),
            sql: f.store.db.prepare('SELECT state,revision FROM players WHERE account_id=?').get(f.session.id),
            pending: structuredClone([...f.store.pending]),
        }),
        encode = f.protocol.encode.bind(f.protocol)
    process.env.LURUKAPS_REWARD_SOURCE_LOG = path.join(directory, 'reward-source.jsonl')
    try {
        f.store.transact(f.session.id, 0, (s) => {
            qualifyCurrentCombatWorld(f.tables, s)
            s.taskRecords.push({ task_id: 400201, count: 1, time: 1 })
        })
        f.call('GMCommand', modelCommand('give', [3, cardId, 2]))
        f.call('GMCommand', modelCommand('give', [5, 500022, 2]))
        const [full, empty] = f
                .state()
                .pets.slice(-2)
                .map((r) => r.guid),
            legacy = [532039, 532048, 533002, 533077, 533011, 533035, 533083, 533086].map((gene_id, index) => ({
                pos: index + 1,
                gene_id,
                gene_lv: 1,
            }))
        f.store.transact(f.session.id, 0, (s) => {
            const a = s.pets.find((r) => r.guid === full),
                b = s.pets.find((r) => r.guid === empty)
            a.gene_infos = structuredClone(legacy)
            a.gene_state = 4
            a.grade = petGrade(f.tables, a)
            b.gene_infos = []
            b.grade = petGrade(f.tables, b)
        })
        const admit = () => {
            f.call('EnterWorldMap', { map_id: 100, point_id: 10045 })
            f.call('MapLoadFinish')
            const m = f.state().player.group_mgrs.find((r) => r.type === 1),
                control = m.groups.find((r) => r.id === m.cur_group).control,
                pos = f.tables
                    .find('worldmap_100', object)
                    .position.split('|')
                    .map((v) => Math.round(Number(v) * 100))
            f.call('StateUpdate', {
                move_msg: {
                    map_id: 100,
                    move: [{ uuid: control, info: { pos: { x: pos[0], y: pos[1], z: pos[2] }, angle: 0 } }],
                },
            })
            f.call('TryCreateWorldObj', { objs: [id] })
        }
        admit()
        const before = snapshot(),
            type = f.protocol.byName.get('CSProtoSyncCatchPetInfo').rsp
        f.protocol.encode = (name, value) => {
            if (name === type) throw Error('birth-genes-preview-codec')
            return encode(name, value)
        }
        assert.throws(scan, /birth-genes-preview-codec/)
        f.protocol.encode = encode
        assert.deepEqual(snapshot(), before)
        const first = scan(),
            profile = structuredClone(f.state().petCatchPreviews[id].profile)
        assert(first.gene_infos.length >= 2 && first.gene_infos.length <= 5)
        assert.deepEqual(f.state().petCatchPreviews[id].gene_source.pool_ids, [1000])
        assert.equal(f.state().petCatchPreviews[id].gene_source.rule_id, 1001)
        assert(profile.comprehension.every((r) => r.level <= 8))
        f.call('WorldDifficultySwitch', { map_id: 100, difficulty: 2 })
        assert.deepEqual(scan(), first, 'changing difficulty cannot reroll the same sealed specimen')
        assert.deepEqual(f.state().petCatchPreviews[id].profile, profile)
        f.call('EnterWorldMap', { map_id: 200, point_id: 20001 })
        f.call('MapLoadFinish')
        admit()
        const next = scan(),
            source = f.state().petCatchPreviews[id].gene_source,
            ordinary = new Set(
                f.tables
                    .get('pet_dnapool')
                    .filter((r) => r.dnaGroup === 1001 && r.talentDnaType === 2)
                    .map((r) => r.dna),
            )
        assert.deepEqual(source.pool_ids, [1001])
        assert.equal(source.rule_id, 1002)
        assert(next.gene_infos.slice(1).every((r) => ordinary.has(r.gene_id)))
        const aptitude = structuredClone(next.comprehension)
        f.store.transact(f.session.id, 0, (s) => {
            const p = s.petCatchPreviews[id]
            delete p.gene_source
            p.profile.gene_infos = structuredClone(legacy)
            p.gene_infos = p.profile.gene_infos
            p.profile.grade = petGrade(f.tables, p.profile)
            p.grade = p.profile.grade
        })
        const corrected = scan()
        assert(corrected.gene_infos.length >= 2 && corrected.gene_infos.length <= 5)
        assert.deepEqual(corrected.comprehension, aptitude)
        assert.deepEqual(scan(), corrected)
        f.call('GMCommand', modelCommand('catchalways', []))
        const key = read(
                'CatchPetCard',
                f.call('CatchPetCard', { is_create: true, item_id: cardId, client_param: '1' }),
            ).catch_key,
            result = read(
                'CatchPet',
                f.call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 }),
            ),
            caught = f.state().pets.find((r) => r.guid === result.guid)
        assert.equal(result.success, true)
        assert.deepEqual(caught.gene_infos, corrected.gene_infos)
        assert.equal(caught.grade, corrected.grade)
        assert.deepEqual(caught.comprehension, corrected.comprehension)
        const count = f.state().pets.length
        assert.equal(
            read('CatchPet', f.call('CatchPet', { tar_id: id, item_id: cardId, catch_key: key, day_weather: 1 })).guid,
            caught.guid,
        )
        assert.equal(f.state().pets.length, count)
        f.call('EnterGame', { open_id: 'capture-birth-genes-current' }, {})
        assert.deepEqual(f.state().pets.find((r) => r.guid === full).gene_infos, legacy)
        assert.deepEqual(f.state().pets.find((r) => r.guid === empty).gene_infos, [])
        assert.deepEqual(f.state().pets.find((r) => r.guid === caught.guid).gene_infos, corrected.gene_infos)
    } finally {
        f.protocol.encode = encode
        f.store.close()
        if (previousLog === undefined) delete process.env.LURUKAPS_REWARD_SOURCE_LOG
        else process.env.LURUKAPS_REWARD_SOURCE_LOG = previousLog
        assert.equal(path.dirname(directory), os.tmpdir())
        assert(path.basename(directory).startsWith('capture-birth-genes-'))
        fs.rmSync(directory, { recursive: true, force: true })
    }
})
